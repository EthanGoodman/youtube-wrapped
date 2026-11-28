"""Accounts: sign-up, login, sessions, CSRF, rate limits, password reset, 2FA, Google, and who-sees-what.
Made-up people only; no network (the breached-password check and Google are stubbed)."""
import base64
import json
import time

import pytest
from conftest import make_client

from ytw.accounts import passwords, totp
from ytw.accounts.api import IDLE_S, Accounts, AuthSettings
from ytw.accounts.authz import Relation, Visibility, can_view, strictest
from ytw.accounts.crypto import Keys, token_hash
from ytw.accounts.google import Google
from ytw.accounts.mail import Outbox
from ytw.accounts.ratelimit import Limit, RateLimiter
from ytw.accounts.store import Store
from ytw.api import create_app
from ytw.config import load_config

PW = "correct horse battery staple glow"          # 33 characters, not in the fake breach list
BREACHED = "password123password123"


def no_breach(prefix: str) -> str:
    """Fake Have I Been Pwned: only BREACHED is in it."""
    import hashlib
    d = hashlib.sha1(BREACHED.encode()).hexdigest().upper()
    return f"{d[5:]}:4200\r\nABCDEF0123456789ABCDEF0123456789ABC:1" if prefix == d[:5] else "0000000000000000000000000000000000A:1"


class FakeGooglePost:
    def __init__(self):
        self.claims = {}

    def __call__(self, url, form):
        payload = base64.urlsafe_b64encode(json.dumps(self.claims).encode()).decode().rstrip("=")
        return {"id_token": f"h.{payload}.s", "access_token": "x"}


@pytest.fixture
def env(tmp_path):
    google_post = FakeGooglePost()
    acc = Accounts(Store(":memory:"), Keys(b"k" * 32), AuthSettings(base_url="http://127.0.0.1"), Outbox(None),
                   limiter=RateLimiter(), google=Google("cid.apps", "csecret", "http://127.0.0.1/api/account/google/callback",
                                                        post=google_post), breach_fetch=no_breach)
    app = create_app(load_config(), static_dir=tmp_path / "nodist", accounts=acc)
    c = make_client(app)
    c.acc, c.google_post = acc, google_post
    return c


def csrf(c) -> dict:
    c.get("/api/account/me")
    return {"X-CSRF-Token": c.cookies.get("mms_csrf")}


def link_token(c, kind: str) -> str:
    body = c.acc.outbox.sent[-1].body
    return body.split(f"/{kind}#", 1)[1].split()[0]


def signup(c, email="ada@example.com", username="ada", password=PW, verify=True):
    r = c.post("/api/account/signup", json={"email": email, "username": username, "password": password}, headers=csrf(c))
    assert r.status_code == 202, r.text
    if verify:
        assert c.post("/api/account/verify", json={"token": link_token(c, "verify")}).status_code == 200


def login(c, who="ada", password=PW, **extra):
    return c.post("/api/account/login", json={"login": who, "password": password, **extra}, headers=csrf(c))


# ------------------------------------------------------------------ passwords and codes

def test_password_rules():
    with pytest.raises(passwords.PasswordRejected, match="at least 15"):
        passwords.check_new("short pass", fetch=no_breach)
    passwords.check_new("short but 2fa", has_2fa=True, fetch=no_breach)          # 8+ is fine with 2FA
    with pytest.raises(passwords.PasswordRejected, match="breach"):
        passwords.check_new(BREACHED, fetch=no_breach)
    with pytest.raises(passwords.PasswordRejected, match="email or username"):
        passwords.check_new("adalovelace1815!!", context=("adalovelace1815@example.com",), fetch=no_breach)
    with pytest.raises(passwords.PasswordRejected, match="repetitive"):
        passwords.check_new("aaaaaaaaaaaaaaaaaaaa", fetch=no_breach)
    with pytest.raises(passwords.PasswordRejected, match="at most"):
        passwords.check_new("x y z " * 40, fetch=no_breach)
    h = passwords.hash_password("ｃａｆé émoji 🎬 long phrase")
    assert h.startswith("$argon2id$v=19$m=19456,t=2,p=1$")
    assert passwords.verify(h, "café émoji 🎬 long phrase".replace("café", "ｃａｆé"))  # NFKC: same password
    assert not passwords.verify(h, "something else entirely")
    assert not passwords.verify(None, "anything")                                  # unknown account


def test_breach_check_sends_only_a_prefix_and_fails_open():
    seen = []
    assert passwords.breach_count(BREACHED, fetch=lambda p: seen.append(p) or no_breach(p)) == 4200
    assert len(seen[0]) == 5
    assert passwords.breach_count(PW, fetch=lambda p: (_ for _ in ()).throw(OSError("offline"))) is None


def test_totp_rfc6238_and_replay():
    secret = base64.b32encode(b"12345678901234567890").decode()
    assert totp.code_at(secret, 59 // 30) == "287082"                # RFC 6238 test vector (SHA-1, last 6 digits)
    now = 1_700_000_000
    code = totp.code_at(secret, now // 30)
    step = totp.verify(secret, code, None, now=now)
    assert step == now // 30
    assert totp.verify(secret, code, step, now=now) is None           # the same code can't be used twice
    assert totp.verify(secret, "000000", None, now=now) is None or totp.code_at(secret, now // 30) == "000000"
    assert totp.verify(secret, totp.code_at(secret, now // 30 - 5), None, now=now) is None   # too old


def test_keys_bind_secrets_to_their_owner():
    k = Keys(b"k" * 32)
    sealed = k.seal("JBSWY3DPEHPK3PXP", "user-a")
    assert k.open(sealed, "user-a") == "JBSWY3DPEHPK3PXP"
    with pytest.raises(Exception):
        k.open(sealed, "user-b")                                       # can't be copied onto another account
    assert b"JBSWY3DP" not in sealed


# ------------------------------------------------------------------ who sees what

def test_visibility_rules():
    stranger = Relation(None, "o")
    follower = Relation("v", "o", follows=True)
    friend = Relation("v", "o", follows=True, followed_by=True)
    owner = Relation("o", "o")
    assert [can_view("public", r) for r in (stranger, follower, friend, owner)] == [True, True, True, True]
    assert [can_view("friends", r) for r in (stranger, follower, friend, owner)] == [False, False, True, True]
    assert [can_view("private", r) for r in (stranger, follower, friend, owner)] == [False, False, False, True]
    # a private account: public things only for approved followers
    assert not can_view("public", Relation(None, "o", owner_private=True))
    assert not can_view("public", Relation("v", "o", owner_private=True))
    assert can_view("public", Relation("v", "o", follows=True, owner_private=True))
    # blocks beat everything except the owner
    assert not can_view("public", Relation("v", "o", follows=True, followed_by=True, blocked=True))
    assert can_view("private", Relation("o", "o", blocked=True))
    # a signed-out viewer is never a friend, even with stray flags
    assert not can_view("friends", Relation(None, "o", follows=True, followed_by=True))
    assert strictest("public", "friends") is Visibility.FRIENDS
    assert strictest("friends", "private", "public") is Visibility.PRIVATE


# ------------------------------------------------------------------ sign up, verify, log in, out

def test_signup_verify_login_logout(env):
    signup(env)
    r = login(env)
    assert r.status_code == 200 and r.json()["user"]["username"] == "ada" and r.json()["user"]["email_verified"]
    cookie = next(c for c in env.cookies.jar if c.name == "mms_session")
    assert cookie.has_nonstandard_attr("HttpOnly") and "lax" in str(cookie._rest).lower()
    assert env.get("/api/account/me").json()["user"]["email"] == "ada@example.com"
    raw = env.cookies.get("mms_session")
    assert env.acc.store.session(token_hash(raw)) is not None and env.acc.store.session(raw) is None  # only the hash is stored
    assert env.post("/api/account/logout", headers=csrf(env)).status_code == 200
    assert env.get("/api/account/me").json()["user"] is None
    # the old cookie is dead on the server, not just deleted in the browser
    env.cookies.set("mms_session", raw)
    assert env.get("/api/account/me").json()["user"] is None


def test_login_never_says_which_part_was_wrong(env):
    signup(env)
    wrong_pw = login(env, password="definitely not the password")
    no_user = login(env, who="nobody", password="definitely not the password")
    assert wrong_pw.status_code == no_user.status_code == 401
    assert wrong_pw.json() == no_user.json()


def test_signup_with_a_taken_email_looks_the_same(env):
    signup(env)
    n = len(env.acc.outbox.sent)
    r = env.post("/api/account/signup", json={"email": "ADA@example.com", "username": "ada2", "password": PW}, headers=csrf(env))
    assert r.status_code == 202 and r.json()["detail"].startswith("Check your email")
    assert "already have one" in env.acc.outbox.sent[n].body                 # the real owner hears about it
    assert env.acc.store.user_by_login("ada2") is None


def test_signup_validation(env):
    env.acc.limiter.limits["signup_ip"] = Limit(50, 3600)   # this test signs up many times
    h = csrf(env)
    bad = [({"email": "nope", "username": "bob", "password": PW}, 422),
           ({"email": "b@example.com", "username": "Bo", "password": PW}, 422),
           ({"email": "b@example.com", "username": "admin", "password": PW}, 409),
           ({"email": "b@example.com", "username": "bob", "password": BREACHED}, 422),
           ({"email": "b@example.com", "username": "bob", "password": "tooshort"}, 422),
           ({"email": "b@example.com", "username": "bob..x", "password": PW}, 422)]
    # (rejected attempts count toward the limit too, so nobody can probe it for free)
    for body, code in bad:
        assert env.post("/api/account/signup", json=body, headers=h).status_code == code, body
    signup(env, "b@example.com", "bob")
    assert env.post("/api/account/signup", json={"email": "c@example.com", "username": "BOB", "password": PW},
                    headers=h).status_code == 409


def test_verify_links_work_once(env):
    signup(env, verify=False)
    token = link_token(env, "verify")
    assert env.post("/api/account/verify", json={"token": token}).status_code == 200
    assert env.post("/api/account/verify", json={"token": token}).status_code == 400
    assert env.post("/api/account/verify", json={"token": "made-up"}).status_code == 400


# ------------------------------------------------------------------ CSRF and sessions

def test_writes_need_the_csrf_token(env):
    signup(env)
    login(env)
    assert env.post("/api/account/logout-everywhere").status_code == 403
    assert env.post("/api/account/logout-everywhere", headers={"X-CSRF-Token": "guess"}).status_code == 403
    assert env.post("/api/account/login", json={"login": "ada", "password": PW}).status_code == 403


def test_sessions_expire_when_idle_and_at_the_limit(env):
    signup(env)
    login(env)
    h = token_hash(env.cookies.get("mms_session"))
    env.acc.store.conn.execute("UPDATE sessions SET last_seen = ? WHERE token_hash = ?", (time.time() - IDLE_S - 5, h))
    assert env.get("/api/account/me").json()["user"] is None
    login(env)
    h = token_hash(env.cookies.get("mms_session"))
    env.acc.store.conn.execute("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", (time.time() - 1, h))
    assert env.get("/api/account/me").json()["user"] is None


def test_login_gives_a_new_session_id(env):
    signup(env)
    login(env)
    first = env.cookies.get("mms_session")
    login(env)
    second = env.cookies.get("mms_session")
    assert first != second and env.acc.store.session(token_hash(first)) is None


def test_logout_everywhere(env):
    signup(env)
    login(env)
    other = make_client(env.app)
    login(other)
    assert other.get("/api/account/me").json()["user"]
    assert env.post("/api/account/logout-everywhere", headers=csrf(env)).status_code == 200
    assert other.get("/api/account/me").json()["user"] is None


# ------------------------------------------------------------------ rate limits

def test_login_is_throttled_per_account_name_whether_or_not_it_exists(env):
    signup(env)
    for who in ("ada", "ghost"):
        codes = [login(env, who=who, password=f"wrong guess number {i}").status_code for i in range(9)]
        assert codes[:8] == [401] * 8 and codes[8] == 429, (who, codes)
    # the real password doesn't get through while locked either
    r = login(env, who="ada")
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_every_api_request_is_rate_limited(env):
    env.app.state.api_limiter.limits["api"] = Limit(5, 60)
    codes = [env.get("/api/build").status_code for _ in range(7)]
    assert codes[:5] == [200] * 5 and codes[5:] == [429, 429]


def test_limiter_window_slides():
    t = [0.0]
    rl = RateLimiter({"x": Limit(2, 10)}, clock=lambda: t[0])
    assert rl.hit("x", "a") == 0 and rl.hit("x", "a") == 0 and rl.hit("x", "a") > 0
    assert rl.hit("x", "b") == 0                       # others aren't affected
    t[0] = 10.5
    assert rl.hit("x", "a") == 0


# ------------------------------------------------------------------ password reset and change

def test_forgot_password_says_the_same_either_way(env):
    signup(env)
    a = env.post("/api/account/forgot", json={"email": "ada@example.com"}, headers=csrf(env))
    b = env.post("/api/account/forgot", json={"email": "ghost@example.com"}, headers=csrf(env))
    assert a.status_code == b.status_code == 202 and a.json() == b.json()


def test_reset_link_works_once_and_signs_out_everywhere(env):
    signup(env)
    login(env)
    env.post("/api/account/forgot", json={"email": "ada@example.com"}, headers=csrf(env))
    token = link_token(env, "reset")
    assert env.post("/api/account/reset", json={"token": token, "password": "short"}, headers=csrf(env)).status_code == 422
    new = "a brand new passphrase for ada"
    assert env.post("/api/account/reset", json={"token": token, "password": new}, headers=csrf(env)).status_code == 200
    assert env.post("/api/account/reset", json={"token": token, "password": new + "x"}, headers=csrf(env)).status_code == 400
    assert env.get("/api/account/me").json()["user"] is None
    assert login(env).status_code == 401 and login(env, password=new).status_code == 200


def test_reset_links_expire(env):
    signup(env)
    env.post("/api/account/forgot", json={"email": "ada@example.com"}, headers=csrf(env))
    token = link_token(env, "reset")
    env.acc.store.conn.execute("UPDATE email_tokens SET expires_at = ?", (time.time() - 1,))
    assert env.post("/api/account/reset", json={"token": token, "password": "another fine passphrase"},
                    headers=csrf(env)).status_code == 400


def test_change_password_signs_out_other_devices(env):
    signup(env)
    login(env)
    other = make_client(env.app)
    login(other)
    h = csrf(env)
    assert env.post("/api/account/password", json={"current_password": "wrong one", "new_password": "x" * 20}, headers=h).status_code == 401
    r = env.post("/api/account/password", json={"current_password": PW, "new_password": "yet another long passphrase"}, headers=h)
    assert r.status_code == 200
    assert env.get("/api/account/me").json()["user"] and other.get("/api/account/me").json()["user"] is None


# ------------------------------------------------------------------ two-factor

def turn_on_2fa(env) -> tuple[str, list[str]]:
    h = csrf(env)
    setup = env.post("/api/account/2fa/setup", headers=h).json()
    assert setup["uri"].startswith("otpauth://totp/") and "<svg" in setup["qr_svg"]
    secret = setup["secret"]
    codes = env.post("/api/account/2fa/enable", json={"code": totp.code_at(secret, int(time.time() // 30))}, headers=h).json()["recovery_codes"]
    return secret, codes


def test_two_factor_login(env):
    signup(env)
    login(env)
    secret, codes = turn_on_2fa(env)
    assert len(codes) == 10 and env.get("/api/account/me").json()["user"]["two_factor"]
    env.post("/api/account/logout", headers=csrf(env))
    r = login(env)
    assert r.status_code == 401 and r.json()["two_factor"] and env.get("/api/account/me").json()["user"] is None
    assert login(env, code="123456").status_code == 401 or totp.code_at(secret, int(time.time() // 30)) == "123456"
    # the code used to switch 2FA on can't be replayed; wait for a newer step by forcing the clock forward
    later = totp.code_at(secret, int(time.time() // 30) + 1)
    assert login(env, code=later).status_code == 200
    env.post("/api/account/logout", headers=csrf(env))
    assert login(env, code=later).status_code == 401                         # same code twice: refused
    assert login(env, recovery_code=codes[0].upper()).status_code == 200      # recovery code, any case
    env.post("/api/account/logout", headers=csrf(env))
    assert login(env, recovery_code=codes[0]).status_code == 401              # works once
    assert env.acc.store.recovery_left(env.acc.store.user_by_login("ada").id) == 9


def test_sensitive_changes_need_a_recent_password(env):
    signup(env)
    login(env)
    h = token_hash(env.cookies.get("mms_session"))
    env.acc.store.conn.execute("UPDATE sessions SET reauth_at = ? WHERE token_hash = ?", (time.time() - 3600, h))
    r = env.post("/api/account/2fa/setup", headers=csrf(env))
    assert r.status_code == 403 and r.headers.get("X-Reauth") == "1"
    assert env.post("/api/account/reauth", json={"password": "nope"}, headers=csrf(env)).status_code == 401
    assert env.post("/api/account/reauth", json={"password": PW}, headers=csrf(env)).status_code == 200
    assert env.post("/api/account/2fa/setup", headers=csrf(env)).status_code == 200


def test_two_factor_secrets_are_encrypted_at_rest(env):
    signup(env)
    login(env)
    secret, _ = turn_on_2fa(env)
    row = env.acc.store.conn.execute("SELECT totp_secret FROM users").fetchone()[0]
    assert secret.encode() not in row
    macs = [r[0] for r in env.acc.store.conn.execute("SELECT code_mac FROM recovery_codes")]
    assert len(macs) == 10 and all(len(m) == 64 for m in macs)


def test_delete_account(env):
    signup(env)
    login(env)
    assert env.post("/api/account/delete", json={"password": "wrong"}, headers=csrf(env)).status_code == 401
    assert env.post("/api/account/delete", json={"password": PW}, headers=csrf(env)).status_code == 200
    assert env.acc.store.user_by_login("ada") is None and env.acc.store.conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
    assert login(env).status_code == 401


# ------------------------------------------------------------------ Google

def google_login(env, claims: dict, *, tamper_state=False, link=False):
    r = env.get("/api/account/google/start" + ("?link=1" if link else ""), follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"].startswith("https://accounts.google.com/")
    from urllib.parse import parse_qs, urlsplit
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert q["code_challenge_method"] == ["S256"] and q["scope"] == ["openid email profile"]
    state, nonce = q["state"][0], q["nonce"][0]
    env.google_post.claims = {"iss": "https://accounts.google.com", "aud": "cid.apps", "exp": time.time() + 600,
                              "nonce": nonce, "sub": "g-123", "email": "grace@example.com", "email_verified": True, **claims}
    return env.get(f"/api/account/google/callback?code=abc&state={'forged' if tamper_state else state}", follow_redirects=False)


def test_google_sign_up_and_back_in(env):
    r = google_login(env, {})
    assert r.status_code == 303 and env.get("/api/account/me").json()["user"]["email"] == "grace@example.com"
    me = env.get("/api/account/me").json()["user"]
    assert me["google"] and not me["has_password"] and me["email_verified"]
    env.post("/api/account/logout", headers=csrf(env))
    google_login(env, {})
    assert env.get("/api/account/me").json()["user"]["username"] == me["username"]   # same account, not a new one


def test_google_answers_are_checked(env):
    for bad, why in [({"aud": "someone-elses-app"}, "audience"), ({"iss": "https://evil.example"}, "issuer"),
                     ({"exp": time.time() - 3600}, "expired"), ({"nonce": "replayed"}, "nonce"),
                     ({"email_verified": False}, "unverified email")]:
        r = google_login(env, bad)
        assert "/login?msg=" in r.headers["location"], why
        assert env.get("/api/account/me").json()["user"] is None, why
    r = google_login(env, {}, tamper_state=True)
    assert "/login?msg=" in r.headers["location"] and env.get("/api/account/me").json()["user"] is None


def test_google_never_takes_over_an_existing_account(env):
    signup(env, email="grace@example.com", username="grace")
    r = google_login(env, {})
    assert "already" in r.headers["location"] and env.get("/api/account/me").json()["user"] is None
    # the owner logs in with their password and connects Google themselves
    login(env, who="grace")
    google_login(env, {}, link=True)
    assert env.get("/api/account/me").json()["user"]["google"]
    env.post("/api/account/logout", headers=csrf(env))
    google_login(env, {})
    assert env.get("/api/account/me").json()["user"]["username"] == "grace"


def test_google_start_isnt_available_without_setup(tmp_path):
    acc = Accounts(Store(":memory:"), Keys(b"k" * 32), AuthSettings(base_url="http://127.0.0.1"), Outbox(None), breach_fetch=no_breach)
    c = make_client(create_app(load_config(), static_dir=tmp_path / "nodist", accounts=acc))
    assert c.get("/api/account/me").json()["google_available"] is False
    assert c.get("/api/account/google/start", follow_redirects=False).status_code == 404


def test_secure_cookie_names_on_https():
    s = AuthSettings(secure_cookies=True)
    assert s.session_cookie.startswith("__Host-") and s.csrf_cookie.startswith("__Host-")


# ------------------------------------------------------------------ regressions from the security test pass

def test_account_answers_are_never_cached(env):
    signup(env)
    login(env)
    for path in ("/api/account/me", "/api/account/sessions", "/api/account/activity"):
        assert env.get(path).headers.get("cache-control") == "no-store", path


def test_failed_logins_do_the_same_work_for_unknown_names(env):
    """A real account mustn't answer slower than a made-up one: both paths write one audit row."""
    signup(env)
    count = lambda: env.acc.store.conn.execute("SELECT COUNT(*) FROM audit WHERE event = 'login_failed'").fetchone()[0]  # noqa: E731
    before = count()
    login(env, password="wrong guess here")
    login(env, who="ghost", password="wrong guess here")
    assert count() == before + 2


def test_forgot_password_does_the_same_work_either_way(env):
    signup(env)
    count = lambda: env.acc.store.conn.execute("SELECT COUNT(*) FROM audit WHERE event = 'reset_requested'").fetchone()[0]  # noqa: E731
    env.post("/api/account/forgot", json={"email": "ada@example.com"}, headers=csrf(env))
    env.post("/api/account/forgot", json={"email": "ghost@example.com"}, headers=csrf(env))
    assert count() == 2


def test_google_starts_on_the_configured_address(tmp_path):
    """Opened on another host name (localhost vs 127.0.0.1), the browser is first sent to the configured one,
    so the state cookie and Google's return address agree."""
    acc = Accounts(Store(":memory:"), Keys(b"k" * 32), AuthSettings(base_url="http://localhost:8000"), Outbox(None),
                   google=Google("cid", "sec", "http://localhost:8000/api/account/google/callback"), breach_fetch=no_breach)
    c = make_client(create_app(load_config(), static_dir=tmp_path / "nodist", accounts=acc))
    r = c.get("/api/account/google/start", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "http://localhost:8000/api/account/google/start"


def test_run_py_ignores_forwarded_headers():
    """Nothing sits in front of the local server, so X-Forwarded-For must not change who a caller is
    (otherwise one machine could dodge every per-address rate limit)."""
    from pathlib import Path
    src = (Path(__file__).resolve().parents[2] / "run.py").read_text(encoding="utf-8")
    assert "proxy_headers=False" in src


# ------------------------------------------------------------------ picking a username

def test_new_google_accounts_pick_their_username(env):
    signup(env, email="taken@example.com", username="grace")       # "grace" is taken by someone else
    r = google_login(env, {})
    assert r.headers["location"] == "/welcome"
    me = env.get("/api/account/me").json()["user"]
    assert me["needs_username"] and me["username"].startswith("grace") and me["username"] != "grace"
    h = csrf(env)
    assert env.post("/api/account/username", json={"username": "grace"}, headers=h).status_code == 409    # someone has it
    assert env.post("/api/account/username", json={"username": "admin"}, headers=h).status_code == 409    # reserved
    assert env.post("/api/account/username", json={"username": "x"}, headers=h).status_code == 422
    assert env.post("/api/account/username", json={"username": "Grace.Hopper"}, headers=h).json()["username"] == "grace.hopper"
    me = env.get("/api/account/me").json()["user"]
    assert me["username"] == "grace.hopper" and not me["needs_username"]
    env.post("/api/account/logout", headers=csrf(env))
    assert google_login(env, {}).headers["location"] == "/"            # asked only once


def test_keeping_the_suggested_username_counts_as_choosing_it(env):
    google_login(env, {})
    name = env.get("/api/account/me").json()["user"]["username"]
    assert env.post("/api/account/username", json={"username": name}, headers=csrf(env)).status_code == 200
    assert not env.get("/api/account/me").json()["user"]["needs_username"]


def test_email_signups_already_chose_a_username(env):
    signup(env)
    login(env)
    assert env.get("/api/account/me").json()["user"]["needs_username"] is False
    assert env.post("/api/account/username", json={"username": "ada2"}).status_code == 403      # CSRF still applies


def test_older_accounts_databases_get_the_new_column(tmp_path):
    import sqlite3
    old = tmp_path / "accounts.db"
    c = sqlite3.connect(old)
    c.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, username TEXT NOT NULL UNIQUE, "
              "password_hash TEXT NOT NULL, email_verified_at REAL, totp_secret BLOB, totp_pending BLOB, totp_last_step INTEGER, "
              "created_at REAL NOT NULL, password_changed_at REAL NOT NULL)")
    c.execute("INSERT INTO users VALUES ('u1','a@example.com','ada','h',NULL,NULL,NULL,NULL,1,1)")
    c.commit()
    c.close()
    s = Store(old)
    assert s.user("u1").username_chosen == 1 and s.user("u1").username == "ada"
