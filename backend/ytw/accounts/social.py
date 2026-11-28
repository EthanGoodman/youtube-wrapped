"""Friends, blocks, taste and finding people.

Friends are mutual: one person sends a request, the other accepts. There is no one-way following.
Blocking either way hides each person from the other completely (profile, search, Explore, leaderboards)
and ends any friendship or request between them.

Taste: each person's shelf sends a short list per kind (their top 25 shows, songs, games...). Matching
two people compares those lists, weighted by rank, using only what the other person lets the viewer see
(the same per-app visibility as their profile). A shared favorite counts most, a shared #1 a lot, a shared
#24 a little; a kind only counts when both people have enough of it, and the answer always says which
things you both love.

Discovery switches: "Show me in Explore" (on by default) hides you from search, matches and lists;
the Everyone leaderboard is opt-in (off by default). Private accounts never appear on leaderboards and
never in taste matches for people who aren't their friends (nothing of theirs is visible to match on).
"""
from __future__ import annotations

import math
import re
import time
from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from .. import images, platforms
from .api import Accounts, check_csrf, client_ip, current_session, limit, short_ip
from .authz import Relation, can_view, strictest

if TYPE_CHECKING:
    from .profiles import Profiles

SCHEMA = """
CREATE TABLE IF NOT EXISTS friend_requests (
    from_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_id);
CREATE TABLE IF NOT EXISTS friends (
    a       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,     -- the smaller id
    b       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    since   REAL NOT NULL,
    PRIMARY KEY (a, b),
    CHECK (a < b)
);
CREATE INDEX IF NOT EXISTS friends_b ON friends(b);
CREATE TABLE IF NOT EXISTS blocks (
    blocker     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    PRIMARY KEY (blocker, blocked)
);
CREATE INDEX IF NOT EXISTS blocks_blocked ON blocks(blocked);
"""

TASTE_MAX = 25                       # per kind
KIND_ONE = {"show": "show", "movie": "movie", "game": "game", "song": "song", "album": "album",
            "artist": "artist", "channel": "channel"}
KIND_MANY = {"show": "shows", "movie": "movies", "game": "games", "song": "songs", "album": "albums",
             "artist": "artists", "channel": "channels"}
GROUPS = {"Shows": ("show",), "Movies": ("movie",), "Games": ("game",), "Music": ("song", "album", "artist"),
          "YouTube": ("channel",)}
MIN_ITEMS = 3                        # fewer than this in a group on either side: "not enough to say"
FAVORITE_BONUS = 1.5
LEADER_GROUPS = {"all": None, "games": {"games"}, "music": {"music"}, "shows": {"netflix", "prime_video", "crunchyroll"},
                 "youtube": {"youtube"}}
SCAN_MAX = 400                       # profiles looked at for matches, newest first


def title_key(title: str) -> str:
    """Same title, any punctuation or case: 'Naruto Shippūden' == 'naruto shippuden!'."""
    return re.sub(r"[\W_]+", "", (title or "").casefold())


def _pair(x: str, y: str) -> tuple[str, str]:
    return (x, y) if x < y else (y, x)


class SocialStore:
    def __init__(self, store):
        self.s = store
        with store.lock:
            store.conn.executescript(SCHEMA)

    def _all(self, sql: str, args: tuple = ()) -> list:
        with self.s.lock:
            return self.s.conn.execute(sql, args).fetchall()

    # -- reads -----------------------------------------------------------------------------------
    def are_friends(self, x: str, y: str) -> bool:
        return self.s._one("SELECT 1 FROM friends WHERE a = ? AND b = ?", _pair(x, y)) is not None

    def friend_ids(self, u: str) -> set[str]:
        return {r[0] for r in self._all("SELECT b FROM friends WHERE a = ? UNION SELECT a FROM friends WHERE b = ?", (u, u))}

    def friend_since(self, u: str) -> dict[str, float]:
        return {r[0]: r[1] for r in self._all(
            "SELECT b, since FROM friends WHERE a = ? UNION SELECT a, since FROM friends WHERE b = ?", (u, u))}

    def blocked_between(self, x: str, y: str) -> bool:
        return self.s._one("SELECT 1 FROM blocks WHERE (blocker = ? AND blocked = ?) OR (blocker = ? AND blocked = ?)",
                           (x, y, y, x)) is not None

    def blocked_ids(self, u: str) -> set[str]:
        """Everyone hidden from u, and from whom u is hidden."""
        return {r[0] for r in self._all("SELECT blocked FROM blocks WHERE blocker = ? UNION SELECT blocker FROM blocks WHERE blocked = ?", (u, u))}

    def blocked_by_me(self, u: str) -> list[str]:
        return [r[0] for r in self._all("SELECT blocked FROM blocks WHERE blocker = ? ORDER BY created_at DESC", (u,))]

    def has_request(self, frm: str, to: str) -> bool:
        return self.s._one("SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?", (frm, to)) is not None

    def incoming(self, u: str) -> list[tuple[str, float]]:
        return [(r[0], r[1]) for r in self._all("SELECT from_id, created_at FROM friend_requests WHERE to_id = ? ORDER BY created_at DESC", (u,))]

    def outgoing(self, u: str) -> list[tuple[str, float]]:
        return [(r[0], r[1]) for r in self._all("SELECT to_id, created_at FROM friend_requests WHERE from_id = ? ORDER BY created_at DESC", (u,))]

    def pending_ids(self, u: str) -> set[str]:
        return {r[0] for r in self._all("SELECT to_id FROM friend_requests WHERE from_id = ? UNION SELECT from_id FROM friend_requests WHERE to_id = ?", (u, u))}

    def relationship(self, viewer: str | None, owner: str) -> str:
        if viewer is None:
            return "none"
        if viewer == owner:
            return "self"
        if self.are_friends(viewer, owner):
            return "friends"
        if self.has_request(viewer, owner):
            return "outgoing"
        if self.has_request(owner, viewer):
            return "incoming"
        return "none"

    # -- writes ----------------------------------------------------------------------------------
    def send(self, frm: str, to: str) -> str:
        """A request, or friendship straight away when they had already asked you. Returns the new state."""
        with self.s.lock:
            if self.has_request(to, frm):
                self.make_friends(frm, to)
                return "friends"
            self.s.conn.execute("INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?,?,?)",
                                (frm, to, time.time()))
            return "outgoing"

    def make_friends(self, x: str, y: str) -> None:
        with self.s.lock:
            self.s.conn.execute("DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)",
                                (x, y, y, x))
            self.s.conn.execute("INSERT OR IGNORE INTO friends (a, b, since) VALUES (?,?,?)", (*_pair(x, y), time.time()))

    def drop_request(self, frm: str, to: str) -> bool:
        return self.s._run("DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?", (frm, to)) > 0

    def unfriend(self, x: str, y: str) -> bool:
        return self.s._run("DELETE FROM friends WHERE a = ? AND b = ?", _pair(x, y)) > 0

    def block(self, blocker: str, blocked: str) -> None:
        with self.s.lock:
            self.unfriend(blocker, blocked)
            self.s.conn.execute("DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)",
                                (blocker, blocked, blocked, blocker))
            self.s.conn.execute("INSERT OR IGNORE INTO blocks (blocker, blocked, created_at) VALUES (?,?,?)",
                                (blocker, blocked, time.time()))

    def unblock(self, blocker: str, blocked: str) -> bool:
        return self.s._run("DELETE FROM blocks WHERE blocker = ? AND blocked = ?", (blocker, blocked)) > 0


# -- taste ----------------------------------------------------------------------------------------

def visible_taste(p: dict, rel: Relation) -> dict[str, dict[str, dict]]:
    """{kind: {key: {"w": weight, "rank", "fav", "title", "image"}}} of what this viewer may see."""
    vis = p["visibility"]

    def app_ok(pid: str) -> bool:
        return pid in platforms.PLATFORMS and can_view(strictest(vis.get("apps", "public"), vis.get(f"app:{pid}", "public")), rel)

    out: dict[str, dict[str, dict]] = {}
    for kind, items in (p.get("taste") or {}).items():
        if kind not in KIND_ONE:
            continue
        bucket = out.setdefault(kind, {})
        for rank, it in enumerate(i for i in items if app_ok(i.get("platform", ""))):
            k = it.get("key") or title_key(it.get("title", ""))
            if k and k not in bucket:
                bucket[k] = {"w": 1 / math.log2(rank + 2), "rank": rank, "fav": False, "title": it["title"], "image": it.get("image")}
    if can_view(vis.get("favorites", "public"), rel):
        for f in p.get("favorites") or []:
            kind, k = f.get("kind"), title_key(f.get("title", ""))
            if kind not in KIND_ONE or not k:
                continue
            bucket = out.setdefault(kind, {})
            item = bucket.setdefault(k, {"w": 0.0, "rank": None, "fav": False, "title": f["title"], "image": f.get("image")})
            item["w"] += FAVORITE_BONUS
            item["fav"] = True
            item["image"] = item.get("image") or f.get("image")
    return out


def _reason(kind: str, a: dict, b: dict) -> str:
    one, many = KIND_ONE[kind], KIND_MANY[kind]
    if a["fav"] and b["fav"]:
        return f"Both your favorite {one}"
    if b["fav"]:
        return f"Their favorite {one}"
    if a["fav"]:
        return f"Your favorite {one}"
    worst = max(a["rank"] or 0, b["rank"] or 0)
    return f"In both your top {10 if worst < 10 else 25} {many}"


def match(mine: dict, theirs: dict, both_max: int = 6) -> dict | None:
    """How much two people's taste overlaps, by kind group, plus what they both love. None when there's
    nothing to compare (no group where both have enough)."""
    groups, both = [], []
    for name, kinds in GROUPS.items():
        va = {(k, key): it for k in kinds for key, it in mine.get(k, {}).items()}
        vb = {(k, key): it for k in kinds for key, it in theirs.get(k, {}).items()}
        if not va and not vb:
            continue
        if len(va) < MIN_ITEMS or len(vb) < MIN_ITEMS:
            if va and vb:
                groups.append({"name": name, "percent": None})
            continue
        shared = va.keys() & vb.keys()
        overlap = sum(min(va[x]["w"], vb[x]["w"]) for x in shared) / min(sum(i["w"] for i in va.values()),
                                                                           sum(i["w"] for i in vb.values()))
        score = math.sqrt(min(1.0, overlap))           # a gentle curve: sharing a few top things already means a lot
        groups.append({"name": name, "percent": round(score * 100), "_w": min(len(va), len(vb))})
        for x in shared:
            a, b = va[x], vb[x]
            both.append({"kind": x[0], "title": b["title"], "image": b.get("image") or a.get("image"),
                         "reason": _reason(x[0], a, b), "_s": a["w"] + b["w"]})
    scored = [g for g in groups if g["percent"] is not None]
    if not scored:
        return None
    total = sum(g["percent"] * g["_w"] for g in scored) / sum(g["_w"] for g in scored)
    both.sort(key=lambda x: -x["_s"])
    return {"percent": round(total),
            "groups": [{"name": g["name"], "percent": g["percent"]} for g in sorted(groups, key=lambda g: -(g["percent"] or -1))],
            "both_love": [{k: v for k, v in x.items() if k != "_s"} for x in both[:both_max]]}


# -- bodies -----------------------------------------------------------------------------------------

class TasteItem(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    platform: str = Field(max_length=40)
    image: str | None = Field(default=None, max_length=500)


class TasteBody(BaseModel):
    kinds: dict[str, list[TasteItem]] = Field(default_factory=dict, max_length=len(KIND_ONE))


class SocialSettings(BaseModel):
    discoverable: bool = True
    leaderboard_public: bool = False


class Who(BaseModel):
    username: str = Field(min_length=1, max_length=30)


def clean_taste(body: TasteBody) -> dict:
    out = {}
    for kind, items in body.kinds.items():
        if kind not in KIND_ONE:
            raise HTTPException(422, f"Unknown kind: {kind}")
        if len(items) > TASTE_MAX:
            raise HTTPException(422, f"Up to {TASTE_MAX} per kind.")
        seen, clean = set(), []
        for it in items:
            if it.platform not in platforms.PLATFORMS:
                raise HTTPException(422, "Unknown app in taste.")
            title = "".join(ch for ch in it.title if ord(ch) >= 32 and ord(ch) != 127).strip()
            k = title_key(title)
            if not k or k in seen:
                continue
            seen.add(k)
            image = it.image
            if image:
                try:
                    images.check_url(image)
                except images.NotAllowed:
                    image = None                        # a picture from anywhere else is just left off
            clean.append({"title": title[:120], "key": k, "platform": it.platform, "image": image})
        out[kind] = clean
    return out


# -- the router -------------------------------------------------------------------------------------

def router(acc: Accounts, prof: Profiles) -> APIRouter:
    r = APIRouter()

    def signed_in(request: Request):
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        limit(acc, "social_read", found[0].token_hash)
        return found

    def writer(request: Request):
        check_csrf(acc, request)
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        limit(acc, "friend_write", found[0].token_hash)
        return found

    def target(me, username: str):
        """The other person, as long as neither has blocked the other. Same answer for 'blocked' and
        'doesn't exist', so a block can't be detected."""
        name = (username or "").strip().lstrip("@").lower()[:30]
        other = acc.store.user_by_login(name) if name else None
        if other is None or other.username != name or prof.social.blocked_between(me.id, other.id):
            raise HTTPException(404, "No one here by that name.")
        if other.id == me.id:
            raise HTTPException(422, "That's you.")
        return other

    # -- friends ---------------------------------------------------------------------------------
    @r.get("/api/friends")
    def my_friends(request: Request):
        s, me = signed_in(request)
        since = prof.social.friend_since(me.id)
        friends = [prof.person(u, me.id, "friends", extra={"since": since[u.id]}) for u in prof.users(since)]
        friends.sort(key=lambda p: (p["display_name"] or p["username"]).lower())
        inc, out = prof.social.incoming(me.id), prof.social.outgoing(me.id)
        inc_users = {u.id: u for u in prof.users([i for i, _ in inc])}
        out_users = {u.id: u for u in prof.users([i for i, _ in out])}
        return {
            "friends": friends,
            "incoming": [prof.person(inc_users[i], me.id, "incoming", extra={"sent_at": t}, with_match=True) for i, t in inc if i in inc_users],
            "outgoing": [prof.person(out_users[i], me.id, "outgoing", extra={"sent_at": t}) for i, t in out if i in out_users],
        }

    @r.get("/api/friends/summary")
    def friends_summary(request: Request):
        found = current_session(acc, request)
        if found is None:
            return {"incoming": 0}
        return {"incoming": len(prof.social.incoming(found[1].id))}

    @r.post("/api/friends/requests")
    def send_request(body: Who, request: Request):
        s, me = writer(request)
        limit(acc, "friend_requests_day", me.id)
        other = target(me, body.username)
        state = prof.social.relationship(me.id, other.id)
        if state == "friends":
            return {"relationship": "friends"}
        state = prof.social.send(me.id, other.id)
        acc.store.audit(me.id, "friend_request" if state == "outgoing" else "friend_added", short_ip(client_ip(request)))
        return {"relationship": state}

    @r.post("/api/friends/requests/{username}/accept")
    def accept(username: str, request: Request):
        s, me = writer(request)
        other = target(me, username)
        if not prof.social.has_request(other.id, me.id):
            raise HTTPException(404, "That request isn't there any more.")
        prof.social.make_friends(me.id, other.id)
        return {"relationship": "friends"}

    @r.post("/api/friends/requests/{username}/decline")
    def decline(username: str, request: Request):
        s, me = writer(request)
        other = target(me, username)
        prof.social.drop_request(other.id, me.id)
        return {"relationship": prof.social.relationship(me.id, other.id)}

    @r.delete("/api/friends/requests/{username}")
    def cancel(username: str, request: Request):
        s, me = writer(request)
        other = target(me, username)
        prof.social.drop_request(me.id, other.id)
        return {"relationship": prof.social.relationship(me.id, other.id)}

    @r.delete("/api/friends/{username}")
    def unfriend(username: str, request: Request):
        s, me = writer(request)
        other = target(me, username)
        prof.social.unfriend(me.id, other.id)
        return {"relationship": prof.social.relationship(me.id, other.id)}

    # -- blocks ----------------------------------------------------------------------------------
    @r.get("/api/blocks")
    def my_blocks(request: Request):
        s, me = signed_in(request)
        return {"blocked": [{"username": u.username} for u in prof.users(prof.social.blocked_by_me(me.id))]}

    @r.post("/api/blocks")
    def block(body: Who, request: Request):
        s, me = writer(request)
        name = body.username.strip().lstrip("@").lower()[:30]
        other = acc.store.user_by_login(name)
        if other is None or other.username != name:
            raise HTTPException(404, "No one here by that name.")
        if other.id == me.id:
            raise HTTPException(422, "That's you.")
        prof.social.block(me.id, other.id)
        acc.store.audit(me.id, "blocked_someone", short_ip(client_ip(request)))
        return {"blocked": True}

    @r.delete("/api/blocks/{username}")
    def unblock(username: str, request: Request):
        s, me = writer(request)
        name = username.strip().lstrip("@").lower()[:30]
        other = acc.store.user_by_login(name)
        if other is not None and other.username == name:
            prof.social.unblock(me.id, other.id)
        return {"blocked": False}

    # -- finding people --------------------------------------------------------------------------
    @r.get("/api/people/search")
    def search(q: str, request: Request):
        s, me = signed_in(request)
        q = q.strip().lstrip("@").casefold()[:30]
        if not q:
            return {"people": []}
        like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        rows = prof.social._all(
            "SELECT u.id FROM users u LEFT JOIN profiles p ON p.user_id = u.id "
            "WHERE u.id != ? AND (u.username LIKE ? ESCAPE '\\' OR lower(coalesce(p.display_name, '')) LIKE ? ESCAPE '\\') "
            "LIMIT 60", (me.id, like, like))
        hidden = prof.social.blocked_ids(me.id)
        friends = prof.social.friend_ids(me.id)
        found = []
        for u in prof.users([row[0] for row in rows if row[0] not in hidden]):
            if not prof.row(u.id)["discoverable"] and u.id not in friends:
                continue
            found.append(u)
        found.sort(key=lambda u: (u.id not in friends, not u.username.startswith(q), u.username))
        return {"people": [prof.person(u, me.id, with_match=True) for u in found[:10]]}

    @r.get("/api/explore")
    def explore(request: Request):
        s, me = signed_in(request)
        mine = visible_taste(prof.row(me.id), Relation(me.id, me.id))
        hidden = prof.social.blocked_ids(me.id) | {me.id}
        friends = prof.social.friend_ids(me.id)
        pending = prof.social.pending_ids(me.id)
        rows = prof.social._all("SELECT user_id FROM profiles WHERE discoverable = 1 ORDER BY updated_at DESC LIMIT ?", (SCAN_MAX,))
        candidates = [u for u in prof.users([row[0] for row in rows]) if u.id not in hidden]

        matches = []
        for u in candidates:
            if u.id in friends or u.id in pending:
                continue
            p = prof.row(u.id)
            m = match(mine, visible_taste(p, prof.relation(u.id, me.id, p)), both_max=3)
            if m and m["both_love"]:
                matches.append((m["percent"], u, m))
        matches.sort(key=lambda x: -x[0])

        same = []
        for f in prof.row(me.id)["favorites"]:
            kind, k = f.get("kind"), title_key(f.get("title", ""))
            people = []
            for u in candidates:
                p = prof.row(u.id)
                if any(x.get("kind") == kind and title_key(x.get("title", "")) == k for x in p["favorites"]) \
                        and can_view(p["visibility"].get("favorites", "public"), prof.relation(u.id, me.id, p)):
                    people.append(u)
            same.append({"kind": kind, "title": f.get("title"), "count": len(people),
                         "people": [prof.person(u, me.id, with_match=True) for u in people[:12]]})

        newest = prof.social._all(
            "SELECT p.user_id FROM profiles p JOIN users u ON u.id = p.user_id "
            "WHERE p.discoverable = 1 AND p.account_private = 0 AND p.apps != '[]' ORDER BY u.created_at DESC LIMIT 30")
        new_people = [u for u in prof.users([row[0] for row in newest]) if u.id not in hidden][:6]
        return {
            "has_taste": any(mine.values()),
            "matches": [prof.person(u, me.id, extra={"match": m}) for _, u, m in matches[:8]],
            "same_favorite": same,
            "new": [prof.person(u, me.id) for u in new_people],
        }

    @r.get("/api/explore/leaderboard")
    def leaderboard(request: Request, scope: str = "friends", group: str = "all"):
        s, me = signed_in(request)
        if scope not in ("friends", "everyone") or group not in LEADER_GROUPS:
            raise HTTPException(422, "Unknown leaderboard.")
        if scope == "friends":
            ids = [me.id, *prof.social.friend_ids(me.id)]
        else:
            rows = prof.social._all("SELECT user_id FROM profiles WHERE leaderboard_public = 1 AND account_private = 0")
            hidden = prof.social.blocked_ids(me.id)
            ids = [row[0] for row in rows if row[0] not in hidden]
        board = []
        for u in prof.users(ids):
            hours = prof.visible_hours(u.id, me.id, LEADER_GROUPS[group])
            if hours > 0:
                board.append((hours, u))
        board.sort(key=lambda x: (-x[0], x[1].username))
        return {"scope": scope, "group": group,
                "rows": [{**prof.person(u, me.id), "rank": i + 1, "hours": round(h, 1)} for i, (h, u) in enumerate(board[:50])]}

    # -- your own taste and settings ------------------------------------------------------------
    @r.put("/api/profile/taste")
    def save_taste(body: TasteBody, request: Request):
        s, me = writer(request)
        prof.save(me.id, taste=clean_taste(body))
        return {"kinds": len(body.kinds)}

    @r.get("/api/profile/social")
    def get_settings(request: Request):
        s, me = signed_in(request)
        p = prof.row(me.id)
        return {"discoverable": bool(p["discoverable"]), "leaderboard_public": bool(p["leaderboard_public"])}

    @r.put("/api/profile/social")
    def put_settings(body: SocialSettings, request: Request):
        s, me = writer(request)
        prof.save(me.id, discoverable=body.discoverable, leaderboard_public=body.leaderboard_public)
        acc.store.audit(me.id, "privacy_changed", short_ip(client_ip(request)))
        return {"discoverable": body.discoverable, "leaderboard_public": body.leaderboard_public}

    return r
