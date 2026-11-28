"""Continue with Google: OpenID Connect, authorization code + PKCE.

The person signs in on Google's own page; we never see their Google password. Each attempt has a
random single-use `state` (also kept in a short-lived cookie, so the answer must come back to the same
browser that started it: no login CSRF), a `nonce` bound into the ID token, and a PKCE verifier. The
ID token comes straight from Google's token endpoint over TLS, so per OpenID Connect Core 3.1.3.7 its
claims are checked (issuer, audience, expiry, nonce, verified email) without a separate signature step.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets as _random
import threading
import time
import urllib.parse
from dataclasses import dataclass

from .. import net

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
ISSUERS = frozenset({"https://accounts.google.com", "accounts.google.com"})
STATE_TTL_S = 600
CLIENT_ID = "GOOGLE_CLIENT_ID"
CLIENT_SECRET = "GOOGLE_CLIENT_SECRET"


class GoogleError(Exception):
    """Sign-in didn't work; the message is safe to show."""


@dataclass
class Pending:
    nonce: str
    verifier: str
    expires: float
    link_user: str | None        # set when a signed-in person is connecting Google to their account


@dataclass
class Identity:
    sub: str                     # Google's stable id for the person
    email: str
    name: str | None


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


class Google:
    def __init__(self, client_id: str | None, client_secret: str | None, redirect_uri: str, post=None):
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self._post = post or self._http_post        # (url, form) -> dict; replaced in tests
        self._pending: dict[str, Pending] = {}
        self._lock = threading.Lock()

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret)

    def start(self, link_user: str | None = None) -> tuple[str, str]:
        """(state, the Google URL to send the browser to)."""
        if not self.configured:
            raise GoogleError("Google sign-in isn't set up on this server.")
        state, nonce, verifier = _random.token_urlsafe(32), _random.token_urlsafe(32), _random.token_urlsafe(48)
        challenge = _b64url(hashlib.sha256(verifier.encode()).digest())
        now = time.time()
        with self._lock:
            for k in [k for k, p in self._pending.items() if p.expires < now]:
                del self._pending[k]
            self._pending[state] = Pending(nonce, verifier, now + STATE_TTL_S, link_user)
        query = urllib.parse.urlencode({
            "client_id": self.client_id, "redirect_uri": self.redirect_uri, "response_type": "code",
            "scope": "openid email profile", "state": state, "nonce": nonce,
            "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account",
        })
        return state, f"{AUTH_URL}?{query}"

    def finish(self, code: str | None, state: str | None, cookie_state: str | None) -> tuple[Identity, str | None]:
        """Check Google's answer; returns the person and the account they were linking to (if any)."""
        if not state or not cookie_state or not _random.compare_digest(state, cookie_state):
            raise GoogleError("That sign-in link didn't come from this browser. Try again.")
        with self._lock:
            p = self._pending.pop(state, None)          # single use
        if p is None or p.expires < time.time():
            raise GoogleError("That sign-in expired. Try again.")
        if not code:
            raise GoogleError("Google sign-in was cancelled.")
        tokens = self._post(TOKEN_URL, {
            "code": code, "client_id": self.client_id, "client_secret": self.client_secret,
            "redirect_uri": self.redirect_uri, "grant_type": "authorization_code", "code_verifier": p.verifier,
        })
        claims = _claims(tokens.get("id_token"))
        if claims.get("iss") not in ISSUERS or claims.get("aud") != self.client_id:
            raise GoogleError("Google's answer wasn't meant for this site.")
        if float(claims.get("exp", 0)) < time.time() - 60:
            raise GoogleError("Google's answer expired. Try again.")
        if not claims.get("nonce") or not _random.compare_digest(str(claims["nonce"]), p.nonce):
            raise GoogleError("Google's answer didn't match this sign-in. Try again.")
        if claims.get("email_verified") not in (True, "true") or not claims.get("email") or not claims.get("sub"):
            raise GoogleError("Your Google account's email isn't verified, so it can't be used here.")
        return Identity(str(claims["sub"]), str(claims["email"]).strip().lower(), claims.get("name")), p.link_user

    @staticmethod
    def _http_post(url: str, form: dict) -> dict:
        try:
            r = net.request("POST", url, form=form, timeout=15, retries=1)
        except net.NetError:
            raise GoogleError("Couldn't reach Google. Try again.") from None
        if not r.ok:
            raise GoogleError("Google refused the sign-in. Try again.")
        return r.json({}) or {}


def _claims(id_token: str | None) -> dict:
    try:
        payload = id_token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (AttributeError, IndexError, ValueError):
        raise GoogleError("Google sent an unreadable answer. Try again.") from None
