"""Profiles: who sees which section, what the owner may save, and profile-picture safety. Made-up people only."""
import io

import pytest
from conftest import make_client
from test_accounts import PW, csrf, login, no_breach, signup

from ytw.accounts.api import Accounts, AuthSettings
from ytw.accounts.crypto import Keys
from ytw.accounts.google import Google
from ytw.accounts.mail import Outbox
from ytw.accounts.store import Store
from ytw.api import create_app
from ytw.config import load_config

POSTER = "https://image.tmdb.org/t/p/w342/abc.jpg"


@pytest.fixture
def env(tmp_path):
    acc = Accounts(Store(":memory:"), Keys(b"k" * 32), AuthSettings(base_url="http://127.0.0.1"), Outbox(None),
                   google=Google(None, None, ""), breach_fetch=no_breach, media_dir=tmp_path / "media")
    app = create_app(load_config(), static_dir=tmp_path / "nodist", accounts=acc)
    c = make_client(app)
    c.acc, c.media = acc, tmp_path / "media"
    signup(c)
    login(c)
    return c


def stranger(env):
    return make_client(env.app)


def save(env, **body):
    base = {"display_name": "Ada L.", "bio": "Watching too much.", "banner_apps": ["netflix", "steam", "spotify"],
            "favorites": [{"kind": "show", "title": "Severance", "subtitle": "Season 2", "image": POSTER, "platform": "netflix"}],
            "visibility": {}}
    return env.put("/api/profile", json={**base, **body}, headers=csrf(env))


def publish_apps(env):
    apps = [{"id": "netflix", "hours": 1962.4, "count": 2734, "unit": "titles", "since": "2016-12"},
            {"id": "steam", "hours": 1161, "count": 37, "unit": "games", "since": "2016-12"},
            {"id": "spotify", "hours": 5651, "count": 102800, "unit": "tracks"}]
    years = [{"year": 2025, "hours": 900, "by_app": {"netflix": 300, "steam": 200, "spotify": 400}},
             {"year": 2026, "hours": 500, "by_app": {"netflix": 100, "steam": 150, "spotify": 250}}]
    return env.put("/api/profile/apps", json={"apps": apps, "years": years}, headers=csrf(env))


def png(w=50, h=40, color=(200, 30, 30)) -> bytes:
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "PNG")
    return buf.getvalue()


# ------------------------------------------------------------------ who sees what

def test_everyone_sees_public_sections(env):
    assert save(env).status_code == 200 and publish_apps(env).status_code == 200
    p = stranger(env).get("/api/profiles/ada").json()
    assert p["display_name"] == "Ada L." and p["favorites"][0]["title"] == "Severance"
    assert [a["id"] for a in p["banner"]] == ["netflix", "steam", "spotify"]
    assert {a["id"]: a["hours"] for a in p["apps"]}["netflix"] == 1962.4
    assert not p["is_owner"] and "visibility" not in p                 # settings are the owner's business


def test_private_and_friends_sections_are_left_out_for_others(env):
    publish_apps(env)
    save(env, visibility={"favorites": "private", "apps": "friends"})
    other = stranger(env).get("/api/profiles/ada").json()
    assert other["favorites"] is None and other["apps"] is None and other["banner"] == []
    assert "Severance" not in str(other) and "1962" not in str(other)  # not sent at all, not just hidden
    mine = env.get("/api/profiles/ada").json()
    assert mine["is_owner"] and mine["favorites"][0]["title"] == "Severance" and mine["apps"]


def test_one_app_can_be_hidden(env):
    publish_apps(env)
    save(env, visibility={"app:steam": "private"})
    other = stranger(env).get("/api/profiles/ada").json()
    assert [a["id"] for a in other["apps"]] == ["netflix", "spotify"]
    assert [a["id"] for a in other["banner"]] == ["netflix", "spotify"]   # hidden apps leave the banner too
    assert "steam" not in [a["id"] for a in other["apps"]]
    assert len(env.get("/api/profiles/ada").json()["apps"]) == 3


def test_a_private_account_shows_only_its_header(env):
    publish_apps(env)
    save(env, account_private=True)
    other = stranger(env).get("/api/profiles/ada").json()
    assert other["display_name"] == "Ada L." and other["account_private"]
    assert other["favorites"] is None and other["apps"] is None and other["banner"] == []


def test_signed_in_strangers_see_no_more_than_signed_out_ones(env):
    publish_apps(env)
    save(env, visibility={"favorites": "friends"})
    bob = stranger(env)
    bob.acc = env.acc
    signup(bob, "bob@example.com", "bob")
    login(bob, "bob")
    assert bob.get("/api/profiles/ada").json()["favorites"] is None


def test_profiles_are_found_by_username_only(env):
    s = stranger(env)
    assert s.get("/api/profiles/ada").status_code == 200
    assert s.get("/api/profiles/ADA").status_code == 200
    assert s.get("/api/profiles/ada@example.com").status_code == 404       # emails never find anyone
    assert s.get("/api/profiles/nobody").status_code == 404
    assert "ada@example.com" not in s.get("/api/profiles/ada").text       # and are never shown


# ------------------------------------------------------------------ what the owner may save

@pytest.mark.parametrize("body", [
    {"favorites": [{"title": "X", "image": "https://evil.example/pixel.gif", "platform": "netflix"}]},
    {"favorites": [{"title": "X", "image": "javascript:alert(1)", "platform": "netflix"}]},
    {"favorites": [{"title": "X", "platform": "myspace"}]},
    {"favorites": [{"kind": "spaceship", "title": "X", "platform": "netflix"}]},
    {"favorites": [{"title": "X", "platform": "netflix"}, {"title": "Y", "platform": "netflix"}]},   # one per app
    {"banner_apps": ["netflix", "steam", "spotify", "youtube"]},
    {"banner_apps": ["netflix", "netflix"]},
    {"banner_apps": ["myspace"]},
    {"visibility": {"apps": "everyone"}},
    {"visibility": {"email": "public"}},
    {"bio": "x" * 281},
    {"display_name": "y" * 51},
])
def test_bad_profile_changes_are_refused(env, body):
    assert save(env, **body).status_code == 422


def test_text_is_cleaned(env):
    save(env, bio="  line one\x00\x07\n\n\n\nline two <script>alert(1)</script>  ")
    bio = stranger(env).get("/api/profiles/ada").json()["bio"]
    assert bio == "line one\n\nline two <script>alert(1)</script>"   # stored as text; the page shows it as text


def test_app_numbers_are_checked(env):
    h = csrf(env)
    assert env.put("/api/profile/apps", json={"apps": [{"id": "netflix", "hours": -5}]}, headers=h).status_code == 422
    assert env.put("/api/profile/apps", json={"apps": [{"id": "netflix", "hours": 10**9}]}, headers=h).status_code == 422
    assert env.put("/api/profile/apps", json={"apps": [{"id": "myspace", "hours": 5}]}, headers=h).status_code == 422
    assert env.put("/api/profile/apps", json={"apps": [{"id": "netflix", "since": "<b>"}]}, headers=h).status_code == 422


def test_profile_writes_need_sign_in_and_csrf(env):
    s = stranger(env)
    s.get("/api/account/me")
    assert s.put("/api/profile", json={}, headers={"X-CSRF-Token": s.cookies.get("mms_csrf")}).status_code == 401
    assert env.put("/api/profile", json={}).status_code == 403
    assert env.post("/api/profile/avatar", content=png()).status_code == 403


# ------------------------------------------------------------------ profile pictures

def test_avatar_is_re_encoded_square_and_served_safely(env):
    r = env.post("/api/profile/avatar", content=png(300, 200), headers=csrf(env))
    assert r.status_code == 200
    url = r.json()["avatar"]
    got = stranger(env).get(url)
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert got.headers["x-content-type-options"] == "nosniff" and "default-src 'none'" in got.headers["content-security-policy"]
    from PIL import Image
    im = Image.open(io.BytesIO(got.content))
    assert im.format == "WEBP" and im.size == (400, 400)
    assert stranger(env).get("/api/profiles/ada").json()["avatar"] == url


def test_avatar_location_data_is_stripped(env):
    from PIL import Image
    im = Image.new("RGB", (64, 64), (10, 120, 200))
    exif = Image.Exif()
    exif[0x8825] = {2: (40.0, 26.0, 46.0), 1: "N"}          # GPS block
    exif[0x010F] = "SpyCam"                                  # camera make
    buf = io.BytesIO()
    im.save(buf, "JPEG", exif=exif)
    assert b"SpyCam" in buf.getvalue()
    url = env.post("/api/profile/avatar", content=buf.getvalue(), headers=csrf(env)).json()["avatar"]
    out = stranger(env).get(url).content
    assert b"SpyCam" not in out and b"Exif" not in out


@pytest.mark.parametrize("data,code", [
    (b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", 415),
    (b"<html><script>alert(1)</script></html>", 415),
    (b"GIF89a" + b"\x00" * 20, 415),                     # looks like a GIF, isn't one
    (b"", 413),
])
def test_bad_avatar_files_are_refused(env, data, code):
    assert env.post("/api/profile/avatar", content=data, headers=csrf(env)).status_code == code


def test_avatar_size_and_bomb_limits(env):
    assert env.post("/api/profile/avatar", content=b"\x89PNG" + b"0" * (7 * 1024 * 1024), headers=csrf(env)).status_code == 413
    from PIL import Image
    buf = io.BytesIO()
    Image.new("1", (9000, 9000)).save(buf, "PNG")       # 81 million pixels in a tiny file
    assert len(buf.getvalue()) < 2_000_000
    assert env.post("/api/profile/avatar", content=buf.getvalue(), headers=csrf(env)).status_code == 415


def test_avatar_urls_cant_reach_other_files(env):
    s = stranger(env)
    for bad in ["/media/avatars/..%2f..%2faccounts.db", "/media/avatars/../../config.toml", "/media/avatars/x.webp",
                "/media/avatars/%2e%2e%2fsecret.webp"]:
        assert s.get(bad).status_code == 404, bad


def test_replacing_or_deleting_removes_the_old_picture(env):
    first = env.post("/api/profile/avatar", content=png(), headers=csrf(env)).json()["avatar"]
    second = env.post("/api/profile/avatar", content=png(color=(1, 2, 3)), headers=csrf(env)).json()["avatar"]
    assert stranger(env).get(first).status_code == 404 and stranger(env).get(second).status_code == 200
    assert env.post("/api/account/delete", json={"password": PW}, headers=csrf(env)).status_code == 200
    assert not any((env.media / "avatars").iterdir())
    assert stranger(env).get("/api/profiles/ada").status_code == 404



# ------------------------------------------------------------------ the top shelf and the year shelf

def test_top_shelf_holds_one_favorite_of_each_kind(env):
    favs = [{"kind": k, "title": f"{k} {i}", "platform": pid} for i, (k, pid) in
            enumerate([("show", "crunchyroll"), ("movie", "netflix"), ("game", "allgames"), ("song", "spotify"),
                       ("album", "spotify"), ("artist", "spotify"), ("channel", "youtube")])]
    assert save(env, favorites=favs).status_code == 200
    got = stranger(env).get("/api/profiles/ada").json()["favorites"]
    assert [f["title"] for f in got] == [f["title"] for f in favs]          # in the order the owner set


def test_years_follow_their_own_setting(env):
    publish_apps(env)
    save(env)
    assert [y["year"] for y in stranger(env).get("/api/profiles/ada").json()["years"]] == [2025, 2026]
    save(env, visibility={"years": "private"})
    assert stranger(env).get("/api/profiles/ada").json()["years"] is None
    assert env.get("/api/profiles/ada").json()["years"]


def test_a_hidden_app_leaves_every_year_total(env):
    """Hiding Steam must also take its hours out of each year, or the total would give them away."""
    publish_apps(env)
    save(env, visibility={"app:steam": "private"})
    y2025 = stranger(env).get("/api/profiles/ada").json()["years"][0]
    assert y2025["hours"] == 700 and "steam" not in y2025["by_app"]
    assert env.get("/api/profiles/ada").json()["years"][0]["hours"] == 900


def test_year_numbers_are_checked(env):
    h = csrf(env)
    bad = [{"year": 1999, "hours": 1}, {"year": 2025, "hours": -1}, {"year": 2025, "hours": 1, "by_app": {"myspace": 1}},
           {"year": 2025, "hours": 1, "by_app": {"netflix": 99999}}]
    for y in bad:
        assert env.put("/api/profile/apps", json={"apps": [], "years": [y]}, headers=h).status_code == 422, y


def test_favorites_saved_before_the_top_shelf_still_show(env):
    """Profiles saved as {kind: item} read back as a list, oldest data first-class."""
    import json as _json
    uid = env.acc.store.user_by_login("ada").id
    env.app.state.profiles.save(uid)                                       # make the row
    env.acc.store.conn.execute("UPDATE profiles SET favorites = ? WHERE user_id = ?",
                               (_json.dumps({"show": {"title": "Old Show", "subtitle": None, "image": None, "platform": "netflix"}}), uid))
    favs = stranger(env).get("/api/profiles/ada").json()["favorites"]
    assert favs == [{"title": "Old Show", "subtitle": None, "image": None, "platform": "netflix", "kind": "show"}]


def test_avif_pictures_work(env):
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (120, 90), (30, 90, 160)).save(buf, "AVIF")
    r = env.post("/api/profile/avatar", content=buf.getvalue(), headers=csrf(env))
    assert r.status_code == 200
    out = Image.open(io.BytesIO(stranger(env).get(r.json()["avatar"]).content))
    assert out.format == "WEBP" and out.size == (400, 400)      # re-saved like every other picture


def test_one_favorite_per_kind(env):
    one_each = [{"kind": "show", "title": "Severance", "platform": "netflix"}, {"kind": "movie", "title": "Dune", "platform": "netflix"},
                {"kind": "album", "title": "Viva La Vida", "platform": "spotify"}, {"kind": "song", "title": "Clocks", "platform": "spotify"}]
    assert save(env, favorites=one_each).status_code == 200       # same app twice is fine
    two_shows = one_each + [{"kind": "show", "title": "Frieren", "platform": "crunchyroll"}]
    r = save(env, favorites=two_shows)
    assert r.status_code == 422 and "One favorite per kind" in r.text
    no_kind = [{"title": "Severance", "platform": "netflix"}]
    assert save(env, favorites=no_kind).status_code == 422


# ------------------------------------------------------------------ apps kept off your shelf

def test_hidden_apps_are_yours_alone(env):
    assert env.get("/api/profile/hidden-apps").json() == {"apps": []}
    r = env.put("/api/profile/hidden-apps", json={"apps": ["netflix", "tiktok", "netflix"]}, headers=csrf(env))
    assert r.json() == {"apps": ["netflix", "tiktok"]}
    assert env.get("/api/profile/hidden-apps").json() == {"apps": ["netflix", "tiktok"]}
    assert env.put("/api/profile/hidden-apps", json={"apps": ["nope"]}, headers=csrf(env)).status_code == 422
    assert env.put("/api/profile/hidden-apps", json={"apps": []}).status_code == 403          # needs the CSRF token
    assert stranger(env).get("/api/profile/hidden-apps").status_code == 401
    assert "hidden_apps" not in stranger(env).get("/api/profiles/ada").json()
