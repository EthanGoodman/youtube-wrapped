"""Rate limits: a sliding window per key ("login:ip:1.2.3.4", "login:who:alice"…).

In memory, so it covers one server process; a hosted deployment with several processes swaps this for a
shared store (Redis) behind the same `hit()` call. Limits are counted per IP address *and* per account
name typed, so one attacker can't spray many accounts and many addresses can't hammer one account. The
per-name counter runs whether or not the account exists, so a lockout never reveals which names are real.
"""
from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass


@dataclass(frozen=True)
class Limit:
    count: int
    per_s: float


# name -> limit. Generous for people, tight for scripts.
LIMITS: dict[str, Limit] = {
    "api": Limit(600, 60),               # every API request, per client
    "login_ip": Limit(20, 300),          # attempts from one address
    "login_who": Limit(8, 900),          # failed attempts against one account name
    "signup_ip": Limit(5, 3600),
    "forgot_ip": Limit(5, 3600),
    "forgot_who": Limit(3, 3600),
    "verify_ip": Limit(20, 3600),
    "reset_ip": Limit(10, 3600),
    "reauth_who": Limit(8, 900),
    "totp_who": Limit(8, 900),
    "account_write": Limit(60, 60),      # settings changes per session
    "social_read": Limit(120, 60),       # search, Explore, friend lists per session
    "friend_write": Limit(30, 60),       # requests, accepts, blocks per session
    "friend_requests_day": Limit(100, 86400),   # friend requests one person can send in a day
}


class RateLimiter:
    def __init__(self, limits: dict[str, Limit] | None = None, clock=time.monotonic):
        self.limits = dict(LIMITS if limits is None else limits)
        self.clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _window(self, key: str, limit: Limit, now: float) -> deque[float]:
        q = self._hits.setdefault(key, deque())
        while q and q[0] <= now - limit.per_s:
            q.popleft()
        return q

    def check(self, name: str, who: str) -> float:
        """Seconds to wait before `who` may try `name` again (0 = go ahead). Doesn't count a hit."""
        limit = self.limits[name]
        now = self.clock()
        with self._lock:
            q = self._window(f"{name}:{who}", limit, now)
            return 0.0 if len(q) < limit.count else max(1.0, q[0] + limit.per_s - now)

    def hit(self, name: str, who: str) -> float:
        """Count one attempt; returns the wait (0 = allowed). A refused attempt isn't counted."""
        limit = self.limits[name]
        now = self.clock()
        with self._lock:
            q = self._window(f"{name}:{who}", limit, now)
            if len(q) >= limit.count:
                return max(1.0, q[0] + limit.per_s - now)
            q.append(now)
            if len(self._hits) > 200_000:          # bound memory: drop windows that have emptied
                for k in [k for k, v in self._hits.items() if not v]:
                    del self._hits[k]
            return 0.0

    def reset(self, name: str, who: str) -> None:
        with self._lock:
            self._hits.pop(f"{name}:{who}", None)
