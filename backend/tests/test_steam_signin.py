"""Sign in through Steam: the return trip is only trusted with the right state cookie, Steam's own fields and
Steam's confirmation. No real Steam calls: the confirmation is faked."""
import urllib.parse

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ytw import steam_signin

STEAM_ID = "76561197960287930"


@pytest.fixture
def app():
    saved = []
    a = FastAPI()
    answers = {"valid": True}
    steam_signin.add_routes(a, saved.append, confirm=lambda fields: answers["valid"])
    c = TestClient(a, base_url="http://127.0.0.1", follow_redirects=False)
    c.saved, c.answers = saved, answers
    return c


def start(c) -> str:
    r = c.get("/api/steam/login")
    assert r.status_code == 303
    to = urllib.parse.urlsplit(r.headers["location"])
    assert to.netloc == "steamcommunity.com" and to.path == "/openid/login"
    q = dict(urllib.parse.parse_qsl(to.query))
    assert q["openid.realm"] == "http://127.0.0.1" and q["openid.mode"] == "checkid_setup"
    return urllib.parse.parse_qs(urllib.parse.urlsplit(q["openid.return_to"]).query)["state"][0]


def steam_says(state, steam_id=STEAM_ID, **override):
    claimed = f"https://steamcommunity.com/openid/id/{steam_id}"
    q = {"state": state, "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "id_res",
         "openid.op_endpoint": steam_signin.STEAM_OP, "openid.claimed_id": claimed, "openid.identity": claimed,
         "openid.return_to": f"http://127.0.0.1/api/steam/callback?state={state}", "openid.response_nonce": "2026-11-28T00:00:00Zabc",
         "openid.assoc_handle": "1234567890", "openid.signed": "signed,op_endpoint", "openid.sig": "x"}
    q.update(override)
    return "/api/steam/callback?" + urllib.parse.urlencode(q)


def test_signing_in_saves_the_steam_id(app):
    state = start(app)
    r = app.get(steam_says(state))
    assert r.status_code == 303 and r.headers["location"] == "/sources?add=steam&steam=ok"
    assert app.saved == [STEAM_ID]


def test_steam_must_confirm_the_answer(app):
    state = start(app)
    app.answers["valid"] = False
    assert "steam=failed" in app.get(steam_says(state)).headers["location"]
    assert app.saved == []


@pytest.mark.parametrize("override", [
    {"openid.op_endpoint": "https://evil.example/openid/login"},
    {"openid.claimed_id": "https://evil.example/openid/id/76561197960287930"},
    {"openid.claimed_id": "https://steamcommunity.com/openid/id/123"},
    {"openid.return_to": "http://evil.example/api/steam/callback"},
    {"openid.mode": "setup_needed"},
])
def test_odd_answers_are_refused(app, override):
    state = start(app)
    assert "steam=failed" in app.get(steam_says(state, **override)).headers["location"]
    assert app.saved == []


def test_without_the_state_cookie_nothing_is_saved(app):
    state = start(app)
    app.cookies.clear()                       # a different browser, or another site's link
    assert "steam=expired" in app.get(steam_says(state)).headers["location"]
    assert app.saved == []


def test_cancel_comes_back_quietly(app):
    state = start(app)
    assert "steam=cancelled" in app.get(steam_says(state, **{"openid.mode": "cancel"})).headers["location"]
