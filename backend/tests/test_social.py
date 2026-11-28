"""Friends, blocks, taste matching, search, Explore and leaderboards. Made-up people only."""
import pytest
from conftest import make_client
from test_accounts import PW, csrf, login, no_breach, signup

from ytw.accounts.api import Accounts, AuthSettings
from ytw.accounts.crypto import Keys
from ytw.accounts.google import Google
from ytw.accounts.mail import Outbox
from ytw.accounts.social import match, title_key
from ytw.accounts.store import Store
from ytw.api import create_app
from ytw.config import load_config


class People:
    def __init__(self, tmp_path):
        self.acc = Accounts(Store(":memory:"), Keys(b"k" * 32), AuthSettings(base_url="http://127.0.0.1"), Outbox(None),
                            google=Google(None, None, ""), breach_fetch=no_breach, media_dir=tmp_path / "media")
        self.app = create_app(load_config(), static_dir=tmp_path / "nodist", accounts=self.acc)

    def make(self, name: str):
        c = make_client(self.app)
        c.acc = self.acc
        signup(c, email=f"{name}@example.com", username=name)
        assert login(c, name, PW).status_code == 200
        return c

    def anon(self):
        return make_client(self.app)


@pytest.fixture
def world(tmp_path):
    w = People(tmp_path)
    w.ada, w.bo, w.cy = w.make("ada"), w.make("bob"), w.make("cyd")
    return w


def post(c, path, **body):
    return c.post(path, json=body or None, headers=csrf(c))


def delete(c, path):
    return c.delete(path, headers=csrf(c))


def befriend(a, b, b_name, a_name):
    assert post(a, "/api/friends/requests", username=b_name).json()["relationship"] == "outgoing"
    assert post(b, f"/api/friends/requests/{a_name}/accept").json()["relationship"] == "friends"


def profile(c, **body):
    base = {"display_name": None, "bio": None, "banner_apps": [], "favorites": [], "visibility": {}}
    r = c.put("/api/profile", json={**base, **body}, headers=csrf(c))
    assert r.status_code == 200, r.text
    return r


def taste(c, **kinds):
    r = c.put("/api/profile/taste", json={"kinds": {k: [{"title": t, "platform": p} for t, p in v] for k, v in kinds.items()}},
              headers=csrf(c))
    assert r.status_code == 200, r.text


def apps(c, *pairs):
    r = c.put("/api/profile/apps", json={"apps": [{"id": i, "hours": h} for i, h in pairs], "years": []}, headers=csrf(c))
    assert r.status_code == 200, r.text


# ------------------------------------------------------------------ requests

def test_request_accept_and_both_see_each_other(world):
    ada, bo = world.ada, world.bo
    assert post(ada, "/api/friends/requests", username="bob").json() == {"relationship": "outgoing"}
    assert bo.get("/api/friends/summary").json() == {"incoming": 1}
    lists = bo.get("/api/friends").json()
    assert [p["username"] for p in lists["incoming"]] == ["ada"] and lists["friends"] == []
    assert [p["username"] for p in ada.get("/api/friends").json()["outgoing"]] == ["bob"]
    assert bo.get("/api/profiles/ada").json()["relationship"] == "incoming"
    assert post(bo, "/api/friends/requests/ada/accept").json() == {"relationship": "friends"}
    assert [p["username"] for p in ada.get("/api/friends").json()["friends"]] == ["bob"]
    assert bo.get("/api/friends/summary").json() == {"incoming": 0}
    assert ada.get("/api/profiles/bob").json()["relationship"] == "friends"
    assert ada.get("/api/profiles/bob").json()["friend_count"] == 1


def test_asking_someone_who_asked_you_makes_you_friends(world):
    assert post(world.ada, "/api/friends/requests", username="bob").json()["relationship"] == "outgoing"
    assert post(world.bo, "/api/friends/requests", username="ada").json()["relationship"] == "friends"


def test_decline_cancel_and_unfriend(world):
    ada, bo = world.ada, world.bo
    post(ada, "/api/friends/requests", username="bob")
    assert post(bo, "/api/friends/requests/ada/decline").json()["relationship"] == "none"
    assert ada.get("/api/friends").json()["outgoing"] == []
    post(ada, "/api/friends/requests", username="bob")
    assert delete(ada, "/api/friends/requests/bob").json()["relationship"] == "none"
    assert bo.get("/api/friends").json()["incoming"] == []
    befriend(ada, bo, "bob", "ada")
    assert delete(bo, "/api/friends/ada").json()["relationship"] == "none"
    assert ada.get("/api/friends").json()["friends"] == []


def test_accepting_a_request_that_was_never_sent_fails(world):
    assert post(world.bo, "/api/friends/requests/ada/accept").status_code == 404


def test_cant_friend_yourself_or_nobody(world):
    assert post(world.ada, "/api/friends/requests", username="ada").status_code == 422
    assert post(world.ada, "/api/friends/requests", username="nobody").status_code == 404
    assert post(world.ada, "/api/friends/requests", username="ada@example.com").status_code == 404   # names, never emails


@pytest.mark.parametrize("call", [
    lambda c: c.post("/api/friends/requests", json={"username": "bob"}),
    lambda c: c.post("/api/friends/requests/bo/accept"),
    lambda c: c.delete("/api/friends/bob"),
    lambda c: c.post("/api/blocks", json={"username": "bob"}),
    lambda c: c.put("/api/profile/taste", json={"kinds": {}}),
    lambda c: c.put("/api/profile/social", json={"discoverable": False}),
])
def test_writes_need_the_csrf_token(world, call):
    assert call(world.ada).status_code == 403


@pytest.mark.parametrize("path", ["/api/friends", "/api/people/search?q=bob", "/api/explore", "/api/explore/leaderboard",
                                  "/api/blocks", "/api/profile/social"])
def test_social_reads_need_sign_in(world, path):
    assert world.anon().get(path).status_code == 401


# ------------------------------------------------------------------ who sees what

def test_friends_only_sections_open_up_for_friends(world):
    ada, bo = world.ada, world.bo
    apps(ada, ("netflix", 100), ("steam", 50))
    profile(ada, visibility={"favorites": "friends", "app:steam": "friends"},
            favorites=[{"kind": "show", "title": "Severance", "platform": "netflix"}])
    seen = bo.get("/api/profiles/ada").json()
    assert seen["favorites"] is None and [a["id"] for a in seen["apps"]] == ["netflix"]
    assert seen["friends_only_apps"] == 1                     # a count, never which app
    befriend(ada, bo, "bob", "ada")
    seen = bo.get("/api/profiles/ada").json()
    assert seen["favorites"][0]["title"] == "Severance" and {a["id"] for a in seen["apps"]} == {"netflix", "steam"}
    assert "friends_only_apps" not in seen
    assert "steam" not in [a["id"] for a in world.cy.get("/api/profiles/ada").json()["apps"]]


def test_private_account_shows_only_the_header_to_non_friends(world):
    ada, bo = world.ada, world.bo
    apps(ada, ("netflix", 100))
    profile(ada, account_private=True, bio="Shows, mostly.", favorites=[{"kind": "show", "title": "Severance", "platform": "netflix"}])
    for viewer in (bo, world.anon()):
        seen = viewer.get("/api/profiles/ada").json()
        assert seen["bio"] == "Shows, mostly." and seen["account_private"]
        assert seen["favorites"] is None and seen["apps"] is None and seen["years"] is None
    befriend(bo, ada, "ada", "bob")
    seen = bo.get("/api/profiles/ada").json()
    assert seen["favorites"] and seen["apps"]


# ------------------------------------------------------------------ blocking

def test_a_block_hides_everything_both_ways_and_ends_the_friendship(world):
    ada, bo = world.ada, world.bo
    befriend(ada, bo, "bob", "ada")
    assert post(bo, "/api/blocks", username="ada").json() == {"blocked": True}
    assert ada.get("/api/friends").json()["friends"] == [] and bo.get("/api/friends").json()["friends"] == []
    assert ada.get("/api/profiles/bob").status_code == 404           # same as no one there
    assert bo.get("/api/profiles/ada").status_code == 404
    assert post(ada, "/api/friends/requests", username="bob").status_code == 404
    assert ada.get("/api/people/search?q=bob").json()["people"] == []
    assert [b["username"] for b in bo.get("/api/blocks").json()["blocked"]] == ["ada"]
    assert world.anon().get("/api/profiles/bob").status_code == 200   # strangers still see a public profile
    delete(bo, "/api/blocks/ada")
    assert ada.get("/api/profiles/bob").status_code == 200


def test_a_block_clears_pending_requests(world):
    post(world.ada, "/api/friends/requests", username="bob")
    post(world.bo, "/api/blocks", username="ada")
    assert world.bo.get("/api/friends").json()["incoming"] == []


# ------------------------------------------------------------------ search and discovery

def test_search_finds_names_and_respects_explore_switch(world):
    ada, bo = world.ada, world.bo
    profile(bo, display_name="Bonnie")
    assert [p["username"] for p in ada.get("/api/people/search?q=bon").json()["people"]] == ["bob"]
    assert [p["username"] for p in ada.get("/api/people/search?q=b").json()["people"]] == ["bob"]
    bo.put("/api/profile/social", json={"discoverable": False}, headers=csrf(bo))
    assert ada.get("/api/people/search?q=bob").json()["people"] == []
    befriend(ada, bo, "bob", "ada")
    assert [p["username"] for p in ada.get("/api/people/search?q=bob").json()["people"]] == ["bob"]   # friends still can
    assert ada.get("/api/people/search?q=%25").json()["people"] == []                                 # no wildcard tricks
    assert ada.get("/api/people/search?q=ada").json()["people"] == []                                 # not yourself


def test_search_never_matches_emails(world):
    assert world.ada.get("/api/people/search?q=example.com").json()["people"] == []


# ------------------------------------------------------------------ taste matching

def test_match_counts_shared_top_picks_and_says_why():
    def side(*titles, fav=None):
        items = {title_key(t): {"w": 1 / (i + 1) ** 0.5, "rank": i, "fav": False, "title": t} for i, t in enumerate(titles)}
        if fav:
            items[title_key(fav)]["fav"] = True
            items[title_key(fav)]["w"] += 1.5
        return {"game": items}
    a = side("Rocket League", "Apex Legends", "Elden Ring", "Hades", fav="Rocket League")
    b = side("Rocket League", "Celeste", "Hades", "Outer Wilds", fav="Rocket League")
    m = match(a, b)
    assert 0 < m["percent"] <= 100 and m["groups"][0]["name"] == "Games"
    assert m["both_love"][0] == {"kind": "game", "title": "Rocket League", "image": None, "reason": "Both your favorite game"}
    assert {x["title"] for x in m["both_love"]} == {"Rocket League", "Hades"}
    assert match(a, side("Tetris", "Minecraft", "Portal", "Doom"))["percent"] == 0
    assert match(a, a)["percent"] == 100
    assert match(a, side("Tetris")) is None                     # too little to say anything


def test_match_only_uses_what_they_share_with_you(world):
    ada, bo = world.ada, world.bo
    games = [("Rocket League", "steam"), ("Hades", "steam"), ("Celeste", "steam"), ("Apex Legends", "steam")]
    taste(ada, game=games)
    taste(bo, game=games)
    assert bo.get("/api/profiles/ada").json()["match"]["percent"] == 100
    profile(ada, visibility={"app:steam": "friends"})
    assert bo.get("/api/profiles/ada").json()["match"] is None
    befriend(ada, bo, "bob", "ada")
    assert bo.get("/api/profiles/ada").json()["match"]["percent"] == 100


def test_taste_is_checked(world):
    c = world.ada
    assert c.put("/api/profile/taste", json={"kinds": {"spaceship": []}}, headers=csrf(c)).status_code == 422
    assert c.put("/api/profile/taste", json={"kinds": {"game": [{"title": "X", "platform": "nope"}]}}, headers=csrf(c)).status_code == 422
    too_many = [{"title": f"Game {i}", "platform": "steam"} for i in range(26)]
    assert c.put("/api/profile/taste", json={"kinds": {"game": too_many}}, headers=csrf(c)).status_code == 422
    odd_pic = [{"title": "Hades", "platform": "steam", "image": "https://evil.example/x.png"}]
    assert c.put("/api/profile/taste", json={"kinds": {"game": odd_pic}}, headers=csrf(c)).status_code == 200
    stored = world.app.state.profiles.row(world.acc.store.user_by_login("ada").id)["taste"]
    assert stored == {"game": [{"title": "Hades", "key": "hades", "platform": "steam", "image": None}]}   # picture left off


def test_explore_suggests_people_with_your_taste(world):
    ada, bo, cy = world.ada, world.bo, world.cy
    games = [("Rocket League", "steam"), ("Hades", "steam"), ("Celeste", "steam"), ("Apex Legends", "steam")]
    taste(ada, game=games)
    taste(bo, game=games)
    taste(cy, game=[("Tetris", "steam"), ("Doom", "steam"), ("Portal", "steam")])
    for c in (bo, cy):
        profile(c, favorites=[{"kind": "game", "title": "Rocket League", "platform": "steam"}] if c is bo else [])
    profile(ada, favorites=[{"kind": "game", "title": "Rocket League", "platform": "steam"}])
    out = ada.get("/api/explore").json()
    assert out["has_taste"] and [p["username"] for p in out["matches"]] == ["bob"]
    assert out["matches"][0]["match"]["both_love"]
    assert out["same_favorite"][0]["title"] == "Rocket League" and [p["username"] for p in out["same_favorite"][0]["people"]] == ["bob"]
    bo.put("/api/profile/social", json={"discoverable": False}, headers=csrf(bo))
    assert ada.get("/api/explore").json()["matches"] == []
    bo.put("/api/profile/social", json={"discoverable": True}, headers=csrf(bo))
    befriend(ada, bo, "bob", "ada")
    assert ada.get("/api/explore").json()["matches"] == []              # already friends: not a suggestion


# ------------------------------------------------------------------ leaderboards

def test_friends_leaderboard_has_you_and_your_friends(world):
    ada, bo, cy = world.ada, world.bo, world.cy
    apps(ada, ("netflix", 100))
    apps(bo, ("netflix", 300), ("steam", 50))
    apps(cy, ("netflix", 900))
    befriend(ada, bo, "bob", "ada")
    rows = ada.get("/api/explore/leaderboard?scope=friends").json()["rows"]
    assert [(r["username"], r["hours"]) for r in rows] == [("bob", 350), ("ada", 100)]
    games = ada.get("/api/explore/leaderboard?scope=friends&group=games").json()["rows"]
    assert [(r["username"], r["hours"]) for r in games] == [("bob", 50)]
    profile(bo, visibility={"app:steam": "private"})
    assert ada.get("/api/explore/leaderboard?scope=friends&group=games").json()["rows"] == []


def test_everyone_leaderboard_is_opt_in_and_never_private(world):
    ada, bo, cy = world.ada, world.bo, world.cy
    for c, h in ((ada, 100), (bo, 300), (cy, 900)):
        apps(c, ("netflix", h))
    assert ada.get("/api/explore/leaderboard?scope=everyone").json()["rows"] == []
    for c in (bo, cy):
        c.put("/api/profile/social", json={"discoverable": True, "leaderboard_public": True}, headers=csrf(c))
    assert [r["username"] for r in ada.get("/api/explore/leaderboard?scope=everyone").json()["rows"]] == ["cyd", "bob"]
    profile(cy, account_private=True)
    assert [r["username"] for r in ada.get("/api/explore/leaderboard?scope=everyone").json()["rows"]] == ["bob"]
    assert ada.get("/api/explore/leaderboard?scope=world").status_code == 422


# ------------------------------------------------------------------ leaving

def test_deleting_an_account_removes_its_friendships_and_requests(world):
    ada, bo, cy = world.ada, world.bo, world.cy
    befriend(ada, bo, "bob", "ada")
    post(cy, "/api/friends/requests", username="bob")
    assert bo.post("/api/account/delete", json={"password": PW}, headers=csrf(bo)).status_code == 200
    assert ada.get("/api/friends").json()["friends"] == [] and cy.get("/api/friends").json()["outgoing"] == []
