"""Account endpoints under /api/account: sign up, verify email, log in (password or Google), 2FA, sessions,
password reset and change, delete account.

Security decisions (OWASP Authentication, Session Management, Forgot Password and API Top 10):
- Sessions, not JWTs: a random 256-bit id in an HttpOnly, SameSite=Lax cookie (Secure + __Host- prefix
  on https), stored server-side only as a SHA-256 hash; idle and absolute expiry; a fresh id at login;
  logout deletes it on the server. Password reset and password change end the other sessions.
- CSRF: every request that changes something needs the X-CSRF-Token header to match the csrf cookie
  (another site can send the cookie but can't read it), on top of SameSite and the Origin check.
- No account enumeration: login fails with one message whatever was wrong; forgot-password and
  resend-verification always answer the same; signing up with a taken email answers like a new
  signup and emails the real owner instead. Unknown accounts still spend the time of a password check.
- Rate limits per address and per account name (ratelimit.py); 429 with Retry-After.
- Sensitive changes (2FA, password, email, delete) need the password typed in the last 15 minutes.
"""
from __future__ import annotations

import io
import ipaddress
import re
import secrets
import time
from dataclasses import dataclass

import segno
from urllib.parse import urlsplit
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from . import passwords, totp
from .crypto import Keys, new_token, token_hash
from .google import Google, GoogleError
from .mail import Outbox
from .ratelimit import RateLimiter
from .store import Session, Store, User

IDLE_S = 14 * 86400           # signed out after two weeks without a visit
LIFETIME_S = 30 * 86400       # and after 30 days whatever happens
REAUTH_S = 15 * 60            # sensitive changes need the password typed in the last 15 minutes
VERIFY_TTL_S = 24 * 3600
RESET_TTL_S = 30 * 60
CSRF_HEADER = "X-CSRF-Token"
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
USERNAME = re.compile(r"^[a-z0-9](?:[a-z0-9_.]{1,28}[a-z0-9])$")
RESERVED = frozenset({
    "admin", "administrator", "root", "support", "help", "api", "app", "www", "mail", "settings", "account",
    "accounts", "login", "logout", "signup", "register", "me", "profile", "profiles", "u", "user", "users",
    "about", "privacy", "terms", "security", "staff", "official", "moderator", "mod", "system", "null",
    "undefined", "mymediashelf", "my.media.shelf", "shelf", "explore", "search", "friends", "followers",
})
LOGIN_FAILED = "Wrong email, username or password."


@dataclass
class AuthSettings:
    base_url: str = "http://localhost:8000"      # where links in emails point (never taken from the Host header)
    secure_cookies: bool = False                  # True on https (adds Secure + the __Host- prefix)

    @property
    def session_cookie(self) -> str:
        return "__Host-mms_session" if self.secure_cookies else "mms_session"

    @property
    def csrf_cookie(self) -> str:
        return "__Host-mms_csrf" if self.secure_cookies else "mms_csrf"

    @property
    def google_cookie(self) -> str:
        return "__Host-mms_google" if self.secure_cookies else "mms_google"


class Accounts:
    """Everything the endpoints share: the database, keys, limits, mail and Google."""

    def __init__(self, store: Store, keys: Keys, settings: AuthSettings, outbox: Outbox,
                 limiter: RateLimiter | None = None, google: Google | None = None, breach_fetch=None,
                 media_dir=None):
        self.store, self.keys, self.settings, self.outbox = store, keys, settings, outbox
        self.media_dir = media_dir            # uploaded profile pictures (None: uploads off)
        self.on_delete: list = []             # cleanups to run when an account is deleted (profile pictures…)
        self.limiter = limiter or RateLimiter()
        self.google = google or Google(None, None, settings.base_url + "/api/account/google/callback")
        self.breach_fetch = breach_fetch      # tests: never reach Have I Been Pwned


# -- request helpers -------------------------------------------------------------------------------

def client_ip(request: Request) -> str:
    """The caller's address. (Behind a reverse proxy in hosting, this reads the proxy's trusted header.)"""
    return request.client.host if request.client else "unknown"


def short_ip(ip: str) -> str:
    """What the audit log keeps: /24 for IPv4, /48 for IPv6 (enough to spot "a new place", not a person)."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "unknown"
    net = ipaddress.ip_network(f"{a}/{24 if a.version == 4 else 48}", strict=False)
    return str(net)


def too_many(wait_s: float) -> HTTPException:
    mins = max(1, round(wait_s / 60))
    return HTTPException(429, f"Too many attempts. Try again in {mins} minute{'s' if mins != 1 else ''}.",
                         headers={"Retry-After": str(int(wait_s) + 1)})


def limit(acc: Accounts, name: str, who: str) -> None:
    wait = acc.limiter.hit(name, who)
    if wait:
        raise too_many(wait)


def norm_email(email: str) -> str:
    return (email or "").strip().lower()


# -- bodies ----------------------------------------------------------------------------------------

class SignupBody(BaseModel):
    email: str = Field(max_length=254)
    username: str = Field(max_length=30)
    password: str = Field(max_length=1024)


class LoginBody(BaseModel):
    login: str = Field(max_length=254)
    password: str = Field(max_length=1024)
    code: str | None = Field(default=None, max_length=20)
    recovery_code: str | None = Field(default=None, max_length=40)


class TokenBody(BaseModel):
    token: str = Field(max_length=200)


class EmailBody(BaseModel):
    email: str = Field(max_length=254)


class ResetBody(BaseModel):
    token: str = Field(max_length=200)
    password: str = Field(max_length=1024)


class PasswordBody(BaseModel):
    password: str = Field(max_length=1024)
    code: str | None = Field(default=None, max_length=20)


class ChangePasswordBody(BaseModel):
    current_password: str | None = Field(default=None, max_length=1024)   # absent for Google-only accounts
    new_password: str = Field(max_length=1024)


class UsernameBody(BaseModel):
    username: str = Field(max_length=30)


def check_username(username: str) -> str:
    """Lower-cased and valid, or a 422/409 that says why."""
    name = username.strip().lower()
    if not USERNAME.match(name) or ".." in name:
        raise HTTPException(422, "Usernames are 3 to 30 letters, numbers, dots or underscores.")
    if name in RESERVED:
        raise HTTPException(409, "That username is taken.")
    return name


class CodeBody(BaseModel):
    code: str = Field(max_length=20)


# -- sessions --------------------------------------------------------------------------------------

def _set_cookies(acc: Accounts, response: Response, token: str | None, csrf: str) -> None:
    s = acc.settings
    if token is not None:
        response.set_cookie(s.session_cookie, token, max_age=LIFETIME_S, path="/", httponly=True,
                            secure=s.secure_cookies, samesite="lax")
    response.set_cookie(s.csrf_cookie, csrf, max_age=LIFETIME_S, path="/", httponly=False,
                        secure=s.secure_cookies, samesite="strict")


def _clear_cookies(acc: Accounts, response: Response) -> None:
    for name in (acc.settings.session_cookie, acc.settings.csrf_cookie):
        response.delete_cookie(name, path="/", secure=acc.settings.secure_cookies,
                               httponly=name == acc.settings.session_cookie, samesite="lax")


def start_session(acc: Accounts, request: Request, response: Response, user: User, how: str) -> None:
    """A brand-new session id (never reuse one from before login) plus a fresh CSRF token."""
    old = request.cookies.get(acc.settings.session_cookie)
    if old:
        acc.store.end_session(token_hash(old))
    token = new_token()
    acc.store.add_session(token_hash(token), user.id, LIFETIME_S, request.headers.get("user-agent"))
    _set_cookies(acc, response, token, new_token())
    acc.store.audit(user.id, f"login:{how}", short_ip(client_ip(request)))


def current_session(acc: Accounts, request: Request) -> tuple[Session, User] | None:
    raw = request.cookies.get(acc.settings.session_cookie)
    if not raw or len(raw) > 200:
        return None
    h = token_hash(raw)
    s = acc.store.session(h)
    now = time.time()
    if s is None:
        return None
    if now > s.expires_at or now - s.last_seen > IDLE_S:
        acc.store.end_session(h)
        return None
    user = acc.store.user(s.user_id)
    if user is None:
        acc.store.end_session(h)
        return None
    if now - s.last_seen > 60:                 # don't write on every request
        acc.store.touch(h)
    return s, user


def check_csrf(acc: Accounts, request: Request) -> None:
    sent = request.headers.get(CSRF_HEADER, "")
    cookie = request.cookies.get(acc.settings.csrf_cookie, "")
    if not sent or not cookie or len(sent) > 200 or not secrets.compare_digest(sent.encode(), cookie.encode()):
        raise HTTPException(403, "This page is out of date. Reload it and try again.")


def needs_recent_login(s: Session) -> None:
    if time.time() - s.reauth_at > REAUTH_S:
        raise HTTPException(403, "For your security, confirm your password first.", headers={"X-Reauth": "1"})


def user_view(acc: Accounts, user: User) -> dict:
    return {
        "id": user.id, "email": user.email, "username": user.username,
        "email_verified": user.email_verified_at is not None,
        "has_password": bool(user.password_hash), "two_factor": user.has_2fa,
        "recovery_codes_left": acc.store.recovery_left(user.id) if user.has_2fa else 0,
        "google": any(i["provider"] == "google" for i in acc.store.identities_of(user.id)),
        "needs_username": not user.username_chosen,
    }


# -- the router ------------------------------------------------------------------------------------

def router(acc: Accounts) -> APIRouter:
    r = APIRouter(prefix="/api/account")

    def signed_in(request: Request) -> tuple[Session, User]:
        found = current_session(acc, request)
        if found is None:
            raise HTTPException(401, "Sign in first.")
        return found

    def writer(request: Request) -> tuple[Session, User]:
        """Signed in + a matching CSRF token + not hammering settings."""
        check_csrf(acc, request)
        s, u = signed_in(request)
        limit(acc, "account_write", s.token_hash)
        return s, u

    def anon_write(request: Request) -> None:
        """Forms used before signing in (login, signup, forgot) still need the CSRF token."""
        check_csrf(acc, request)

    def send_verify(user: User) -> None:
        token = new_token()
        acc.store.add_email_token(token_hash(token), user.id, "verify", VERIFY_TTL_S)
        acc.outbox.send(user.email, "Confirm your email for My Media Shelf",
                        f"Hi {user.username},\n\nConfirm your email:\n{acc.settings.base_url}/verify#{token}\n\n"
                        "The link works once, for 24 hours. If you didn't sign up, ignore this email.")

    def notice(user: User, what: str) -> None:
        acc.outbox.send(user.email, f"My Media Shelf: {what}",
                        f"Hi {user.username},\n\n{what} on your account just now.\n\n"
                        f"If that wasn't you, reset your password: {acc.settings.base_url}/forgot")

    @r.get("/me")
    def me(request: Request, response: Response):
        """Who's signed in (or null), and a CSRF token for the next form."""
        found = current_session(acc, request)
        csrf = request.cookies.get(acc.settings.csrf_cookie) or new_token()
        _set_cookies(acc, response, None, csrf)
        response.headers["Cache-Control"] = "no-store"
        return {"user": user_view(acc, found[1]) if found else None, "google_available": acc.google.configured}

    @r.post("/signup", status_code=202, dependencies=[Depends(anon_write)])
    def signup(body: SignupBody, request: Request):
        limit(acc, "signup_ip", client_ip(request))
        email, username = norm_email(body.email), body.username.strip().lower()
        if not EMAIL.match(email):
            raise HTTPException(422, "That doesn't look like an email address.")
        if not USERNAME.match(username) or ".." in username:
            raise HTTPException(422, "Usernames are 3 to 30 letters, numbers, dots or underscores.")
        if username in RESERVED:
            raise HTTPException(409, "That username is taken.")
        try:
            passwords.check_new(body.password, context=(email, username), fetch=acc.breach_fetch)
        except passwords.PasswordRejected as e:
            raise HTTPException(422, str(e)) from None
        email_taken, name_taken = acc.store.taken(email, username)
        if name_taken:
            raise HTTPException(409, "That username is taken.")         # usernames are public anyway
        done = {"detail": "Check your email to confirm your address, then log in."}
        if email_taken:
            # answer exactly like a new signup; tell the real owner instead
            existing = acc.store.user_by_login(email)
            passwords.hash_password(body.password)                      # same time as a real signup
            if existing:
                acc.outbox.send(email, "Someone tried to sign up with your email",
                                f"Someone tried to create a My Media Shelf account with this email. You already have one "
                                f"(username {existing.username}).\nLog in: {acc.settings.base_url}/login\n"
                                f"Forgot your password? {acc.settings.base_url}/forgot")
            return done
        user = acc.store.create_user(email, username, passwords.hash_password(body.password))
        acc.store.audit(user.id, "signup", short_ip(client_ip(request)))
        send_verify(user)
        return done

    @r.post("/verify")
    def verify(body: TokenBody, request: Request):
        limit(acc, "verify_ip", client_ip(request))
        uid = acc.store.use_email_token(token_hash(body.token), "verify")
        if not uid:
            raise HTTPException(400, "That link is invalid or expired. Log in to get a new one.")
        acc.store.mark_verified(uid)
        acc.store.audit(uid, "email_verified", short_ip(client_ip(request)))
        return {"detail": "Email confirmed. You can log in."}

    @r.post("/verify/resend", status_code=202, dependencies=[Depends(anon_write)])
    def resend(body: EmailBody, request: Request):
        limit(acc, "forgot_ip", client_ip(request))
        email = norm_email(body.email)
        if not acc.limiter.hit("forgot_who", email):
            user = acc.store.user_by_login(email)
            if user and user.email == email and user.email_verified_at is None:
                send_verify(user)
        return {"detail": "If that account needs confirming, we've sent a new link."}

    @r.post("/login", dependencies=[Depends(anon_write)])
    def login(body: LoginBody, request: Request, response: Response):
        ip, who = client_ip(request), norm_email(body.login)
        limit(acc, "login_ip", ip)
        wait = acc.limiter.check("login_who", who)       # counted whether or not the account exists
        if wait:
            raise too_many(wait)
        user = acc.store.user_by_login(who) if who else None
        if not passwords.verify(user.password_hash if user else None, body.password):
            acc.limiter.hit("login_who", who)
            # the same database write either way, so a real account doesn't answer measurably slower
            acc.store.audit(user.id if user else None, "login_failed", short_ip(ip))
            raise HTTPException(401, LOGIN_FAILED)
        if user.has_2fa:
            if not body.code and not body.recovery_code:
                return JSONResponse({"two_factor": True, "detail": "Enter the 6-digit code from your authenticator app."}, status_code=401)
            limit(acc, "totp_who", user.id)
            if not second_factor(user, body.code, body.recovery_code):
                acc.store.audit(user.id, "2fa_failed", short_ip(ip))
                return JSONResponse({"two_factor": True, "detail": "That code didn't work. Try the newest one."}, status_code=401)
            acc.limiter.reset("totp_who", user.id)
        acc.limiter.reset("login_who", who)
        if passwords.needs_rehash(user.password_hash):
            acc.store.rehash(user.id, passwords.hash_password(body.password))
        start_session(acc, request, response, user, "password")
        return {"user": user_view(acc, user)}

    def second_factor(user: User, code: str | None, recovery: str | None) -> bool:
        if code and user.totp_secret:
            secret = acc.keys.open(user.totp_secret, user.id)
            step = totp.verify(secret, code, user.totp_last_step)
            if step is not None:
                acc.store.set_totp(user.id, last_step=step)
                return True
            return False
        if recovery:
            ok = acc.store.use_recovery_code(user.id, acc.keys.mac(totp.clean_recovery(recovery)))
            if ok:
                acc.store.audit(user.id, "recovery_code_used", None)
                notice(user, "A recovery code was used to sign in")
            return ok
        return False

    @r.post("/logout")
    def logout(request: Request, response: Response):
        check_csrf(acc, request)
        raw = request.cookies.get(acc.settings.session_cookie)
        if raw:
            acc.store.end_session(token_hash(raw))
        _clear_cookies(acc, response)
        return {"detail": "Signed out."}

    @r.post("/logout-everywhere")
    def logout_all(response: Response, sess=Depends(writer)):
        s, u = sess
        acc.store.end_sessions(u.id)
        acc.store.audit(u.id, "logout_everywhere", None)
        _clear_cookies(acc, response)
        return {"detail": "Signed out on every device."}

    @r.get("/sessions")
    def sessions(sess=Depends(signed_in)):
        s, u = sess
        return [{"current": x.token_hash == s.token_hash, "created_at": x.created_at, "last_seen": x.last_seen,
                 "device": x.user_agent} for x in acc.store.sessions_of(u.id)]

    @r.get("/activity")
    def activity(sess=Depends(signed_in)):
        return acc.store.audit_of(sess[1].id)

    @r.post("/forgot", status_code=202, dependencies=[Depends(anon_write)])
    def forgot(body: EmailBody, request: Request):
        limit(acc, "forgot_ip", client_ip(request))
        email = norm_email(body.email)
        if not acc.limiter.hit("forgot_who", email):
            user = acc.store.user_by_login(email)
            if user and user.email == email:
                token = new_token()
                acc.store.add_email_token(token_hash(token), user.id, "reset", RESET_TTL_S)
                acc.outbox.send(user.email, "Reset your My Media Shelf password",
                                f"Hi {user.username},\n\nChoose a new password:\n{acc.settings.base_url}/reset#{token}\n\n"
                                "The link works once, for 30 minutes. If you didn't ask, ignore this email: your password hasn't changed.")
                acc.store.audit(user.id, "reset_requested", short_ip(client_ip(request)))
            else:
                acc.store.audit(None, "reset_requested", short_ip(client_ip(request)))   # same write, same time
        return {"detail": "If there's an account with that email, we've sent a reset link."}

    @r.post("/reset", dependencies=[Depends(anon_write)])
    def reset(body: ResetBody, request: Request, response: Response):
        limit(acc, "reset_ip", client_ip(request))
        h = token_hash(body.token)
        row = acc.store._one("SELECT user_id FROM email_tokens WHERE token_hash = ? AND purpose = 'reset' "
                             "AND used_at IS NULL AND expires_at > ?", (h, time.time()))
        user = acc.store.user(row["user_id"]) if row else None
        if user is None:
            raise HTTPException(400, "That link is invalid or expired. Ask for a new one.")
        try:
            passwords.check_new(body.password, has_2fa=user.has_2fa, context=(user.email, user.username), fetch=acc.breach_fetch)
        except passwords.PasswordRejected as e:
            raise HTTPException(422, str(e)) from None
        if acc.store.use_email_token(h, "reset") != user.id:       # single use, even if two requests race
            raise HTTPException(400, "That link is invalid or expired. Ask for a new one.")
        acc.store.set_password(user.id, passwords.hash_password(body.password))
        acc.store.mark_verified(user.id)                            # they proved they read the inbox
        acc.store.end_sessions(user.id)
        acc.store.audit(user.id, "password_reset", short_ip(client_ip(request)))
        notice(user, "Your password was reset")
        _clear_cookies(acc, response)
        return {"detail": "Password changed. Log in with the new one."}

    @r.post("/username")
    def change_username(body: UsernameBody, request: Request, sess=Depends(writer)):
        s, u = sess
        name = check_username(body.username)
        if name == u.username:
            acc.store.set_username(u.id, name)            # keeping the suggested one counts as choosing it
            return {"username": name}
        if not acc.store.set_username(u.id, name):
            raise HTTPException(409, "That username is taken.")
        acc.store.audit(u.id, "username_changed", short_ip(client_ip(request)))
        return {"username": name}

    @r.post("/reauth")
    def reauth(body: PasswordBody, request: Request, sess=Depends(writer)):
        s, u = sess
        limit(acc, "reauth_who", u.id)
        if not passwords.verify(u.password_hash or None, body.password):
            raise HTTPException(401, "That password isn't right.")
        if u.has_2fa and not second_factor(u, body.code, None):
            raise HTTPException(401, "Enter the current code from your authenticator app.")
        acc.store.touch(s.token_hash, reauth=True)
        acc.limiter.reset("reauth_who", u.id)
        return {"detail": "Confirmed."}

    @r.post("/password")
    def change_password(body: ChangePasswordBody, request: Request, sess=Depends(writer)):
        s, u = sess
        if u.password_hash:
            limit(acc, "reauth_who", u.id)
            if not passwords.verify(u.password_hash, body.current_password or ""):
                raise HTTPException(401, "Your current password isn't right.")
        else:
            needs_recent_login(s)                                   # Google-only account adding a password
        try:
            passwords.check_new(body.new_password, has_2fa=u.has_2fa, context=(u.email, u.username), fetch=acc.breach_fetch)
        except passwords.PasswordRejected as e:
            raise HTTPException(422, str(e)) from None
        acc.store.set_password(u.id, passwords.hash_password(body.new_password))
        acc.store.end_sessions(u.id, keep=s.token_hash)             # everywhere else signs out
        acc.store.touch(s.token_hash, reauth=True)
        acc.store.audit(u.id, "password_changed", short_ip(client_ip(request)))
        notice(u, "Your password was changed")
        return {"detail": "Password changed. Other devices were signed out."}

    @r.post("/2fa/setup")
    def setup_2fa(sess=Depends(writer)):
        s, u = sess
        needs_recent_login(s)
        if u.has_2fa:
            raise HTTPException(409, "Two-factor sign-in is already on.")
        secret = totp.new_secret()
        acc.store.set_totp(u.id, pending=acc.keys.seal(secret, u.id))
        uri = totp.provisioning_uri(secret, u.email)
        buf = io.BytesIO()
        segno.make(uri, error="m").save(buf, kind="svg", scale=5, border=2, dark="#1A1714", light="#FBF6EC", xmldecl=False)
        return {"secret": secret, "uri": uri, "qr_svg": buf.getvalue().decode()}

    @r.post("/2fa/enable")
    def enable_2fa(body: CodeBody, request: Request, sess=Depends(writer)):
        s, u = sess
        needs_recent_login(s)
        if u.has_2fa or u.totp_pending is None:
            raise HTTPException(409, "Start two-factor setup first.")
        limit(acc, "totp_who", u.id)
        secret = acc.keys.open(u.totp_pending, u.id)
        step = totp.verify(secret, body.code, None)
        if step is None:
            raise HTTPException(422, "That code didn't match. Check your phone's time and try the newest code.")
        codes = totp.new_recovery_codes()
        acc.store.set_totp(u.id, secret=acc.keys.seal(secret, u.id), last_step=step)
        acc.store.set_recovery_codes(u.id, [acc.keys.mac(totp.clean_recovery(c)) for c in codes])
        acc.store.audit(u.id, "2fa_enabled", short_ip(client_ip(request)))
        notice(u, "Two-factor sign-in was turned on")
        return {"recovery_codes": codes}

    @r.post("/2fa/disable")
    def disable_2fa(body: PasswordBody, request: Request, sess=Depends(writer)):
        s, u = sess
        limit(acc, "reauth_who", u.id)
        if not u.has_2fa:
            raise HTTPException(409, "Two-factor sign-in is already off.")
        if not u.password_hash:
            needs_recent_login(s)
        elif not passwords.verify(u.password_hash, body.password):
            raise HTTPException(401, "That password isn't right.")
        if not second_factor(u, body.code, None):
            raise HTTPException(401, "Enter the current code from your authenticator app.")
        acc.store.set_totp(u.id, clear=True)
        acc.store.audit(u.id, "2fa_disabled", short_ip(client_ip(request)))
        notice(u, "Two-factor sign-in was turned off")
        return {"detail": "Two-factor sign-in is off."}

    @r.post("/2fa/recovery-codes")
    def new_codes(request: Request, sess=Depends(writer)):
        s, u = sess
        needs_recent_login(s)
        if not u.has_2fa:
            raise HTTPException(409, "Turn on two-factor sign-in first.")
        codes = totp.new_recovery_codes()
        acc.store.set_recovery_codes(u.id, [acc.keys.mac(totp.clean_recovery(c)) for c in codes])
        acc.store.audit(u.id, "recovery_codes_replaced", short_ip(client_ip(request)))
        return {"recovery_codes": codes}

    @r.post("/delete")
    def delete_account(body: PasswordBody, request: Request, response: Response, sess=Depends(writer)):
        s, u = sess
        needs_recent_login(s)
        limit(acc, "reauth_who", u.id)
        if u.password_hash and not passwords.verify(u.password_hash, body.password):
            raise HTTPException(401, "That password isn't right.")
        if u.has_2fa and not second_factor(u, body.code, None):
            raise HTTPException(401, "Enter the current code from your authenticator app.")
        acc.store.audit(u.id, "account_deleted", short_ip(client_ip(request)))
        acc.outbox.send(u.email, "Your My Media Shelf account was deleted", "Your account and everything in it were deleted.")
        for cleanup in acc.on_delete:
            cleanup(u.id)
        acc.store.delete_user(u.id)
        _clear_cookies(acc, response)
        return {"detail": "Your account is deleted."}

    # -- Google ----------------------------------------------------------------------------------
    @r.get("/google/start")
    def google_start(request: Request, link: bool = False):
        # start on the configured address, so the state cookie lives where Google sends the browser back
        want = urlsplit(acc.settings.base_url).netloc
        if want and request.headers.get("host") != want:
            return RedirectResponse(f"{acc.settings.base_url}/api/account/google/start" + ("?link=1" if link else ""), status_code=303)
        link_user = None
        if link:
            found = current_session(acc, request)
            if found is None:
                raise HTTPException(401, "Sign in first.")
            needs_recent_login(found[0])
            link_user = found[1].id
        limit(acc, "login_ip", client_ip(request))
        try:
            state, url = acc.google.start(link_user)
        except GoogleError as e:
            raise HTTPException(404, str(e)) from None
        resp = RedirectResponse(url, status_code=303)
        resp.set_cookie(acc.settings.google_cookie, state, max_age=600, path="/", httponly=True,
                        secure=acc.settings.secure_cookies, samesite="lax")
        return resp

    @r.get("/google/callback")
    def google_callback(request: Request, code: str | None = None, state: str | None = None):
        back = lambda where, msg=None: _go(acc, where, msg)  # noqa: E731
        try:
            ident, link_user = acc.google.finish(code, state, request.cookies.get(acc.settings.google_cookie))
        except GoogleError as e:
            return back("/login", str(e))
        owner = acc.store.identity_user("google", ident.sub)
        if link_user:                                           # connecting Google from settings
            if owner and owner != link_user:
                return back("/account", "That Google account is already connected to another account.")
            if not owner:
                acc.store.link_identity("google", ident.sub, link_user, ident.email)
                user = acc.store.user(link_user)
                if user:
                    acc.store.audit(user.id, "google_linked", short_ip(client_ip(request)))
                    notice(user, "A Google account was connected")
            return back("/account", "Google is connected.")
        if owner:
            user = acc.store.user(owner)
        else:
            existing = acc.store.user_by_login(ident.email)
            if existing:
                # never attach to an existing account by email alone: that would let whoever controls a
                # matching Google address into someone else's account
                return back("/login", "There's already an account with that email. Log in with your password, "
                                      "then connect Google in your account settings.")
            user = acc.store.create_user(ident.email, _free_username(acc, ident.email), "", chosen=False)
            acc.store.mark_verified(user.id)
            acc.store.link_identity("google", ident.sub, user.id, ident.email)
            acc.store.audit(user.id, "signup:google", short_ip(client_ip(request)))
        resp = back("/" if user.username_chosen else "/welcome")   # new Google accounts pick a username first
        start_session(acc, request, resp, user, "google")      # a new session counts as a fresh sign-in
        return resp

    @r.post("/google/unlink")
    def google_unlink(request: Request, sess=Depends(writer)):
        s, u = sess
        needs_recent_login(s)
        if not u.password_hash:
            raise HTTPException(409, "Add a password first, or you'd have no way to sign in.")
        if not acc.store.unlink_identity("google", u.id):
            raise HTTPException(404, "Google isn't connected.")
        acc.store.audit(u.id, "google_unlinked", short_ip(client_ip(request)))
        notice(u, "Google was disconnected")
        return {"detail": "Google is disconnected."}

    return r


def _go(acc: Accounts, where: str, message: str | None = None) -> RedirectResponse:
    from urllib.parse import quote
    resp = RedirectResponse(where + (f"?msg={quote(message)}" if message else ""), status_code=303)
    resp.delete_cookie(acc.settings.google_cookie, path="/", secure=acc.settings.secure_cookies)
    return resp


def _free_username(acc: Accounts, email: str) -> str:
    """A starting username for a Google sign-up (they can change it later): the email name, cleaned."""
    base = re.sub(r"[^a-z0-9_.]", "", email.split("@")[0].lower()).strip("._")[:20] or "reader"
    if len(base) < 3:
        base = (base + "reader")[:20]
    for i in range(1000):
        name = base if i == 0 else f"{base}{i}"
        if name not in RESERVED and USERNAME.match(name) and not any(acc.store.taken("", name)):
            return name
    return f"user{new_token()[:8].lower()}"
