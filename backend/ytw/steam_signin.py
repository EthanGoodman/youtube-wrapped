"""Sign in through Steam: Steam's own OpenID 2.0 sign-in, so nobody pastes an API key or a profile link.

The browser goes to Steam, the person signs in on Steam's page, and Steam sends them back with their SteamID.
Steam's answer is then checked with Steam itself (check_authentication) before it's trusted, and only a
17-digit SteamID from steamcommunity.com is accepted. A one-time state cookie ties the return trip to the
browser that started it, so another site can't plant someone else's Steam account. The Web API key is the
site's own setting (STEAM_API_KEY), never asked of the person.
"""
from __future__ import annotations

import re
import secrets as _secrets
import urllib.parse
from collections.abc import Callable

from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse

from . import net

STEAM_OP = "https://steamcommunity.com/openid/login"
IDENTIFIER_SELECT = "http://specs.openid.net/auth/2.0/identifier_select"
OPENID_NS = "http://specs.openid.net/auth/2.0"
CLAIMED = re.compile(r"^https://steamcommunity\.com/openid/id/(\d{17})$")
STATE_COOKIE = "mms_steam_state"
STATE_TTL_S = 600


def confirm_with_steam(fields: dict[str, str]) -> bool:
    """Ask Steam whether this answer really came from it (OpenID check_authentication)."""
    data = {k: v for k, v in fields.items() if k.startswith("openid.")}
    data["openid.mode"] = "check_authentication"
    try:
        r = net.request("POST", STEAM_OP, form=data, timeout=15, retries=1)
    except net.NetError:
        return False
    text = r.body.decode("utf-8", "replace")
    return r.ok and any(line.strip() == "is_valid:true" for line in text.splitlines())


def add_routes(app: FastAPI, on_signed_in: Callable[[str], None],
               confirm: Callable[[dict[str, str]], bool] = confirm_with_steam) -> None:
    def back(ok: bool, reason: str = "") -> RedirectResponse:
        q = "steam=ok" if ok else f"steam={urllib.parse.quote(reason or 'failed')}"
        resp = RedirectResponse(f"/sources?add=steam&{q}", status_code=303)
        resp.delete_cookie(STATE_COOKIE, path="/api/steam")
        return resp

    @app.get("/api/steam/login", include_in_schema=False)
    def steam_login(request: Request):
        state = _secrets.token_urlsafe(24)
        base = str(request.base_url).rstrip("/")
        params = {
            "openid.ns": OPENID_NS, "openid.mode": "checkid_setup",
            "openid.return_to": f"{base}/api/steam/callback?state={state}", "openid.realm": base,
            "openid.identity": IDENTIFIER_SELECT, "openid.claimed_id": IDENTIFIER_SELECT,
        }
        resp = RedirectResponse(f"{STEAM_OP}?{urllib.parse.urlencode(params)}", status_code=303)
        resp.set_cookie(STATE_COOKIE, state, max_age=STATE_TTL_S, httponly=True, samesite="lax", path="/api/steam",
                        secure=request.url.scheme == "https")
        return resp

    @app.get("/api/steam/callback", include_in_schema=False)
    def steam_callback(request: Request):
        q = dict(request.query_params)
        state, cookie = q.get("state", ""), request.cookies.get(STATE_COOKIE, "")
        if not state or not cookie or len(state) > 100 or not _secrets.compare_digest(state, cookie):
            return back(False, "expired")
        if q.get("openid.mode") == "cancel":
            return back(False, "cancelled")
        base = str(request.base_url).rstrip("/")
        claimed = CLAIMED.match(q.get("openid.claimed_id", ""))
        if (q.get("openid.mode") != "id_res" or q.get("openid.op_endpoint") != STEAM_OP or claimed is None
                or q.get("openid.identity") != q.get("openid.claimed_id")
                or q.get("openid.return_to") != f"{base}/api/steam/callback?state={state}"):
            return back(False, "failed")
        if not confirm(q):
            return back(False, "failed")
        on_signed_in(claimed.group(1))
        return back(True)
