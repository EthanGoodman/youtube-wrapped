"""Profiles: /api/profiles/{username} for anyone (what they're allowed to see), /api/profile for the owner.

What a viewer gets is decided section by section with authz.can_view, on the server; a hidden section is
left out of the answer entirely, never sent and hidden by the page. The header (picture, name, username,
bio) is always visible, like most social apps, so people can find and add you even when the rest is
private. Banner apps show only if the viewer may see that app. Someone who blocked you, or whom you
blocked, gets "no one here" (the same as a name that doesn't exist).

Everything the owner sends is checked: lengths, known platforms only, numbers in range, favorite pictures
only from the platforms' own image hosts (images.check_url). Profile pictures are decoded and re-saved by
the server (Pillow): resized, metadata (GPS, camera) stripped, anything hidden in the file dropped.
"""
from __future__ import annotations

import io
import json
import re
import time
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .. import images, platforms
from .api import Accounts, check_csrf, client_ip, current_session, limit, short_ip
from .authz import Relation, Visibility, can_view, strictest
from .crypto import new_token
from .social import SocialStore, match, visible_taste

SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles (
    user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name   TEXT,
    bio            TEXT,
    avatar         TEXT,                     -- file name in media/avatars
    account_private INTEGER NOT NULL DEFAULT 0,
    banner_apps    TEXT NOT NULL DEFAULT '[]',   -- up to 3 platform ids
    favorites      TEXT NOT NULL DEFAULT '[]',   -- the top shelf: [{title, subtitle, image, platform, kind}], up to 8
    apps           TEXT NOT NULL DEFAULT '[]',   -- the owner's app numbers, as last saved from their shelf
    years          TEXT NOT NULL DEFAULT '[]',   -- [{year, hours, by_app: {id: hours}}], as last saved
    visibility     TEXT NOT NULL DEFAULT '{}',   -- {"favorites": "public", "apps": "friends", "app:netflix": "private"}
    taste          TEXT NOT NULL DEFAULT '{}',   -- {kind: [{title, key, platform, image}]}, top 25 each, for matching
    discoverable   INTEGER NOT NULL DEFAULT 1,   -- "Show me in Explore": search, matches, lists
    leaderboard_public INTEGER NOT NULL DEFAULT 0,   -- on the Everyone leaderboard (opt-in)
    hidden_apps    TEXT NOT NULL DEFAULT '[]',   -- apps you'll never add: kept off your shelf (only you see this)
    updated_at     REAL NOT NULL
);
"""
SECTIONS = ("favorites", "apps", "years")
FAVORITE_KINDS = ("game", "song", "show", "album", "artist", "channel", "movie")
TOP_SHELF_MAX = 16             # one favorite per app, so never more than the apps there are
AVATAR_MAX_BYTES = 6 * 1024 * 1024
AVATAR_SIZE = 400
AVATAR_NAME = re.compile(r"^[A-Za-z0-9_-]{30,60}\.webp$")
MAX_HOURS = 24 * 366 * 60                 # sixty years of nonstop viewing: anything above is nonsense
DEFAULT_VIS = {"favorites": Visibility.PUBLIC.value, "apps": Visibility.PUBLIC.value, "years": Visibility.PUBLIC.value}

Vis = Literal["public", "friends", "private"]


class Favorite(BaseModel):
    kind: str | None = Field(default=None, max_length=20)
    title: str = Field(min_length=1, max_length=120)
    subtitle: str | None = Field(default=None, max_length=120)
    image: str | None = Field(default=None, max_length=500)
    platform: str = Field(max_length=40)


class AppNumbers(BaseModel):
    id: str = Field(max_length=40)
    hours: float | None = Field(default=None, ge=0, le=MAX_HOURS)
    count: int | None = Field(default=None, ge=0, le=100_000_000)     # items, or likes for social apps
    unit: str | None = Field(default=None, max_length=30)
    since: str | None = Field(default=None, max_length=10, pattern=r"^\d{4}-\d{2}(-\d{2})?$")


class YearNumbers(BaseModel):
    year: int = Field(ge=2000, le=2100)
    hours: float = Field(ge=0, le=24 * 366 * 3)
    by_app: dict[str, float] = Field(default_factory=dict, max_length=40)


class ProfileBody(BaseModel):
    display_name: str | None = Field(default=None, max_length=50)
    bio: str | None = Field(default=None, max_length=280)
    account_private: bool = False
    banner_apps: list[str] = Field(default_factory=list, max_length=3)
    favorites: list[Favorite] = Field(default_factory=list, max_length=TOP_SHELF_MAX)
    visibility: dict[str, Vis] = Field(default_factory=dict)


class HiddenAppsBody(BaseModel):
    apps: list[str] = Field(default_factory=list, max_length=60)


class AppsBody(BaseModel):
    apps: list[AppNumbers] = Field(max_length=40)
    years: list[YearNumbers] = Field(default_factory=list, max_length=100)


def _clean_text(s: str | None) -> str | None:
    """Trim, drop control characters (keeps line breaks in bios), collapse runs of blank lines."""
    if s is None:
        return None
    s = "".join(ch for ch in s if ch in "\n" or (ord(ch) >= 32 and ord(ch) != 127)).strip()
    return re.sub(r"\n{3,}", "\n\n", s) or None


def _known(pid: str) -> bool:
    return pid in platforms.PLATFORMS


class Profiles:
    def __init__(self, acc: Accounts, media_dir: Path | None):
        self.acc = acc
        self.media = media_dir
        with acc.store.lock:
            acc.store.conn.executescript(SCHEMA)
            cols = {c[1] for c in acc.store.conn.execute("PRAGMA table_info(profiles)")}
            for col, ddl in (("years", "TEXT NOT NULL DEFAULT '[]'"), ("taste", "TEXT NOT NULL DEFAULT '{}'"),
                             ("discoverable", "INTEGER NOT NULL DEFAULT 1"), ("leaderboard_public", "INTEGER NOT NULL DEFAULT 0"),
                             ("hidden_apps", "TEXT NOT NULL DEFAULT '[]'")):
                if col not in cols:                       # profiles saved before this column existed
                    acc.store.conn.execute(f"ALTER TABLE profiles ADD COLUMN {col} {ddl}")
        self.social = SocialStore(acc.store)
        self.shown = lambda pid: True             # which apps the app lists at all (create_app: social apps off)

    def row(self, user_id: str) -> dict:
        r = self.acc.store._one("SELECT * FROM profiles WHERE user_id = ?", (user_id,))
        if r is None:
            return {"user_id": user_id, "display_name": None, "bio": None, "avatar": None, "account_private": 0,
                    "banner_apps": [], "favorites": [], "apps": [], "years": [], "visibility": dict(DEFAULT_VIS),
                    "taste": {}, "discoverable": 1, "leaderboard_public": 0, "hidden_apps": []}
        d = dict(r)
        for k in ("banner_apps", "favorites", "apps", "years", "visibility", "taste", "hidden_apps"):
            d[k] = json.loads(d[k])
        if isinstance(d["favorites"], dict):            # saved before the top shelf: {kind: item}
            d["favorites"] = [{**v, "kind": k} for k, v in d["favorites"].items() if v]
        d["visibility"] = {**DEFAULT_VIS, **d["visibility"]}
        return d

    def save(self, user_id: str, **fields) -> None:
        cur = self.row(user_id)
        cur.update(fields)
        with self.acc.store.lock:
            self.acc.store.conn.execute(
                "INSERT OR REPLACE INTO profiles (user_id, display_name, bio, avatar, account_private, banner_apps, "
                "favorites, apps, years, visibility, taste, discoverable, leaderboard_public, hidden_apps, updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (user_id, cur["display_name"], cur["bio"], cur["avatar"], int(bool(cur["account_private"])),
                 json.dumps(cur["banner_apps"]), json.dumps(cur["favorites"]), json.dumps(cur["apps"]),
                 json.dumps(cur["years"]), json.dumps(cur["visibility"]), json.dumps(cur["taste"]),
                 int(bool(cur["discoverable"])), int(bool(cur["leaderboard_public"])), json.dumps(cur["hidden_apps"]), time.time()))

    # -- people --------------------------------------------------------------------------------
    def relation(self, owner_id: str, viewer_id: str | None, p: dict | None = None) -> Relation:
        p = p if p is not None else self.row(owner_id)
        if viewer_id is None or viewer_id == owner_id:
            return Relation(viewer_id, owner_id, owner_private=bool(p["account_private"]))
        return Relation(viewer_id, owner_id, is_friend=self.social.are_friends(viewer_id, owner_id),
                        blocked=self.social.blocked_between(viewer_id, owner_id), owner_private=bool(p["account_private"]))

    def users(self, ids) -> list:
        out = []
        for i in ids:
            u = self.acc.store.user(i)
            if u is not None:
                out.append(u)
        return out

    def _app_visible(self, p: dict, pid: str, rel: Relation) -> bool:
        vis = p["visibility"]
        return can_view(strictest(vis.get("apps", "public"), vis.get(f"app:{pid}", "public")), rel)

    def visible_hours(self, owner_id: str, viewer_id: str | None, group: set | None = None) -> float:
        """Hours across the apps this viewer may see (All games is left out: it repeats the stores)."""
        p = self.row(owner_id)
        rel = self.relation(owner_id, viewer_id, p)
        if not can_view(p["visibility"].get("apps", "public"), rel):
            return 0.0
        total = 0.0
        for a in p["apps"]:
            pid = a["id"]
            if pid == "allgames" or not _known(pid) or not self.shown(pid) or not self._app_visible(p, pid, rel):
                continue
            if group is not None and pid not in group and platforms.PLATFORMS[pid].family not in group:
                continue
            total += a.get("hours") or 0
        return total

    def person(self, u, viewer_id: str | None, relationship: str | None = None, extra: dict | None = None,
               with_match: bool = False) -> dict:
        """A person in a list: picture, names, how you stand, their visible hours, and (asked for) the match."""
        p = self.row(u.id)
        out = {"username": u.username, "display_name": p["display_name"],
               "avatar": f"/media/avatars/{p['avatar']}" if p["avatar"] else None,
               "account_private": bool(p["account_private"]),
               "relationship": relationship or self.social.relationship(viewer_id, u.id),
               "hours": round(self.visible_hours(u.id, viewer_id), 1)}
        if with_match and viewer_id:
            mine = visible_taste(self.row(viewer_id), Relation(viewer_id, viewer_id))
            out["match"] = match(mine, visible_taste(p, self.relation(u.id, viewer_id, p)), both_max=3)
        if extra:
            out.update(extra)
        return out

    # -- what a viewer sees ------------------------------------------------------------------
    def view(self, owner, viewer_id: str | None) -> dict:
        p = self.row(owner.id)
        rel = self.relation(owner.id, viewer_id, p)
        vis = p["visibility"]

        def app_visible(pid: str) -> bool:
            return self.shown(pid) and can_view(strictest(vis.get("apps", "public"), vis.get(f"app:{pid}", "public")), rel)

        apps = [self._app_out(a) for a in p["apps"] if _known(a["id"]) and app_visible(a["id"])]
        by_id = {a["id"]: a for a in apps}
        out = {
            "username": owner.username, "display_name": p["display_name"], "bio": p["bio"],
            "avatar": f"/media/avatars/{p['avatar']}" if p["avatar"] else None,
            "account_private": bool(p["account_private"]), "is_owner": rel.is_owner,
            "banner": [by_id[a] for a in p["banner_apps"] if a in by_id],
            "favorites": p["favorites"] if can_view(vis.get("favorites", "public"), rel) else None,
            "apps": apps if can_view(vis.get("apps", "public"), rel) else None,
            # a year's split by app leaves out the apps this viewer may not see
            "years": ([{"year": y["year"],
                        "hours": round(sum(h for a, h in y.get("by_app", {}).items() if _known(a) and app_visible(a)), 1),
                        "by_app": {a: h for a, h in y.get("by_app", {}).items() if _known(a) and app_visible(a)}}
                       for y in p["years"]] if can_view(vis.get("years", "public"), rel) else None),
        }
        out["relationship"] = self.social.relationship(viewer_id, owner.id)
        friend_ids = self.social.friend_ids(owner.id)
        out["friend_count"] = len(friend_ids)
        if viewer_id and not rel.is_owner:
            out["mutual_count"] = len(friend_ids & self.social.friend_ids(viewer_id))
            mine = visible_taste(self.row(viewer_id), Relation(viewer_id, viewer_id))
            out["match"] = match(mine, visible_taste(p, rel))
        # apps only friends can see: a count, so a visitor knows there's more (never which ones)
        if not rel.is_owner and not rel.friends and not rel.owner_private and out["apps"] is not None:
            out["friends_only_apps"] = sum(1 for a in p["apps"] if _known(a["id"]) and a["id"] != "allgames" and self.shown(a["id"])
                                           and not app_visible(a["id"])
                                           and strictest(vis.get("apps", "public"), vis.get(f"app:{a['id']}", "public")) == Visibility.FRIENDS)
        if rel.is_owner:
            out["visibility"] = vis
            out["banner_apps"] = p["banner_apps"]
            out["discoverable"] = bool(p["discoverable"])
            out["leaderboard_public"] = bool(p["leaderboard_public"])
        return out

    @staticmethod
    def _app_out(a: dict) -> dict:
        m = platforms.PLATFORMS[a["id"]]
        return {"id": a["id"], "name": m.name, "family": m.family, "hours": a.get("hours"), "count": a.get("count"),
                "unit": a.get("unit"), "since": a.get("since")}

    # -- profile pictures -------------------------------------------------------------------
    def store_avatar(self, user_id: str, data: bytes) -> str:
        from PIL import Image, ImageOps, UnidentifiedImageError
        if self.media is None:
            raise HTTPException(503, "Picture uploads aren't set up on this server.")
        if not data or len(data) > AVATAR_MAX_BYTES:
            raise HTTPException(413, "Pictures can be up to 6 MB.")
        Image.MAX_IMAGE_PIXELS = 40_000_000            # refuse decompression bombs
        try:
            with Image.open(io.BytesIO(data)) as im:
                if im.format not in ("JPEG", "PNG", "WEBP", "GIF", "AVIF"):
                    raise HTTPException(415, "Use a JPEG, PNG, WebP, AVIF or GIF picture.")
                im.seek(0)                                 # first frame only
                im = ImageOps.exif_transpose(im)          # honor rotation, then drop all metadata
                im = im.convert("RGB")
                side = min(im.size)
                left, top = (im.width - side) // 2, (im.height - side) // 2
                im = im.crop((left, top, left + side, top + side)).resize((AVATAR_SIZE, AVATAR_SIZE), Image.Resampling.LANCZOS)
                buf = io.BytesIO()
                im.save(buf, "WEBP", quality=85)          # a fresh file: nothing from the upload survives but pixels
        except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError, SyntaxError):
            raise HTTPException(415, "That file isn't a picture we can read.") from None
        folder = self.media / "avatars"
        folder.mkdir(parents=True, exist_ok=True)
        name = f"{new_token()}.webp"
        (folder / name).write_bytes(buf.getvalue())
        old = self.row(user_id)["avatar"]
        self.save(user_id, avatar=name)
        self.delete_avatar_file(old)
        return name

    def delete_avatar_file(self, name: str | None) -> None:
        if name and AVATAR_NAME.match(name) and self.media:
            (self.media / "avatars" / name).unlink(missing_ok=True)


def router(acc: Accounts, prof: Profiles) -> APIRouter:
    r = APIRouter()

    def owner_session(request: Request):
        check_csrf(acc, request)
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        limit(acc, "account_write", found[0].token_hash)
        return found

    @r.get("/api/profiles/{username}")
    def public_profile(username: str, request: Request):
        owner = acc.store.user_by_login(username.strip().lower()[:30])
        if owner is None or owner.username != username.strip().lower():      # usernames only, never emails
            raise HTTPException(404, "No one here by that name.")
        found = current_session(acc, request)
        if found and found[1].id != owner.id and prof.social.blocked_between(found[1].id, owner.id):
            raise HTTPException(404, "No one here by that name.")           # a block looks like no one there
        return prof.view(owner, found[1].id if found else None)

    @r.get("/api/profile")
    def my_profile(request: Request):
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        return prof.view(found[1], found[1].id)

    @r.put("/api/profile")
    def save_profile(body: ProfileBody, request: Request, sess=Depends(owner_session)):
        s, u = sess
        favorites = []
        kinds_used = [f.kind for f in body.favorites]
        if len(set(kinds_used)) != len(kinds_used):
            raise HTTPException(422, "One favorite per kind.")
        for fav in body.favorites:
            if fav.kind not in FAVORITE_KINDS:
                raise HTTPException(422, f"Unknown favorite: {fav.kind}")
            if not _known(fav.platform):
                raise HTTPException(422, "Unknown app on a favorite.")
            if fav.image:
                try:
                    images.check_url(fav.image)
                except images.NotAllowed:
                    raise HTTPException(422, "Favorite pictures must come from the app's own image server.") from None
            favorites.append({"kind": fav.kind, "title": _clean_text(fav.title), "subtitle": _clean_text(fav.subtitle),
                              "image": fav.image, "platform": fav.platform})
        for key in body.visibility:
            if key not in SECTIONS and not (key.startswith("app:") and _known(key[4:])):
                raise HTTPException(422, f"Unknown setting: {key}")
        if any(not _known(a) for a in body.banner_apps) or len(set(body.banner_apps)) != len(body.banner_apps):
            raise HTTPException(422, "Pick up to 3 different apps for the banner.")
        prof.save(u.id, display_name=_clean_text(body.display_name), bio=_clean_text(body.bio),
                  account_private=body.account_private, banner_apps=body.banner_apps, favorites=favorites,
                  visibility={**DEFAULT_VIS, **body.visibility})
        acc.store.audit(u.id, "profile_saved", short_ip(client_ip(request)))
        return prof.view(u, u.id)

    @r.put("/api/profile/apps")
    def save_apps(body: AppsBody, sess=Depends(owner_session)):
        """The numbers from your own shelf, as you choose to show them."""
        s, u = sess
        apps = []
        for a in body.apps:
            if not _known(a.id):
                raise HTTPException(422, f"Unknown app: {a.id}")
            apps.append({"id": a.id, "hours": round(a.hours, 1) if a.hours is not None else None, "count": a.count,
                         "unit": _clean_text(a.unit), "since": a.since})
        years = []
        for y in body.years:
            if any(not _known(a) or h < 0 or h > 24 * 366 for a, h in y.by_app.items()):
                raise HTTPException(422, "Odd numbers for a year.")
            years.append({"year": y.year, "hours": round(y.hours, 1), "by_app": {a: round(h, 1) for a, h in y.by_app.items()}})
        prof.save(u.id, apps=apps, years=sorted(years, key=lambda y: y["year"]))
        return {"apps": len(apps), "years": len(years)}

    @r.get("/api/profile/hidden-apps")
    def get_hidden_apps(request: Request):
        """Apps you've taken off your shelf. Only ever shown to you."""
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        return {"apps": prof.row(found[1].id)["hidden_apps"]}

    @r.put("/api/profile/hidden-apps")
    def put_hidden_apps(body: HiddenAppsBody, sess=Depends(owner_session)):
        s, u = sess
        apps = list(dict.fromkeys(body.apps))
        if any(not _known(a) for a in apps):
            raise HTTPException(422, "Unknown app.")
        prof.save(u.id, hidden_apps=apps)
        return {"apps": apps}

    @r.post("/api/profile/avatar")
    async def upload_avatar(request: Request):
        s, u = owner_session(request)
        size = request.headers.get("content-length")
        if size and size.isdigit() and int(size) > AVATAR_MAX_BYTES:
            raise HTTPException(413, "Pictures can be up to 6 MB.")
        data = bytearray()
        async for chunk in request.stream():
            data += chunk
            if len(data) > AVATAR_MAX_BYTES:
                raise HTTPException(413, "Pictures can be up to 6 MB.")
        name = prof.store_avatar(u.id, bytes(data))
        acc.store.audit(u.id, "avatar_changed", short_ip(client_ip(request)))
        return {"avatar": f"/media/avatars/{name}"}

    @r.delete("/api/profile/avatar")
    def remove_avatar(sess=Depends(owner_session)):
        s, u = sess
        prof.delete_avatar_file(prof.row(u.id)["avatar"])
        prof.save(u.id, avatar=None)
        return {"avatar": None}

    @r.get("/media/avatars/{name}", include_in_schema=False)
    def avatar_file(name: str):
        if not AVATAR_NAME.match(name) or prof.media is None:
            raise HTTPException(404)
        path = prof.media / "avatars" / name
        if not path.is_file():
            raise HTTPException(404)
        return FileResponse(path, media_type="image/webp", headers={
            "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'"})

    return r
