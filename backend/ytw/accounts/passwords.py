"""Passwords: Argon2id hashing and the rules a new password must pass.

Follows OWASP's Password Storage and Authentication cheat sheets:
- Argon2id with 19 MiB of memory, 2 iterations, 1 lane (their minimum recommended setting); a unique
  random salt per hash comes with the library. Hashes made with older settings are upgraded at login.
- At least 15 characters (8 when the account has 2FA), at most 128, any characters including spaces
  and emoji; no "must contain a symbol" rules. Text is Unicode-normalized (NFKC) so the same password
  typed on two keyboards hashes the same.
- Passwords seen in data breaches are refused, checked with Have I Been Pwned's k-anonymity range API:
  only the first 5 hex characters of the password's SHA-1 leave this machine, never the password.
"""
from __future__ import annotations

import hashlib
import logging
import unicodedata

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from .. import net

log = logging.getLogger(__name__)

MIN_LENGTH = 15
MIN_LENGTH_WITH_2FA = 8
MAX_LENGTH = 128
HIBP_RANGE = "https://api.pwnedpasswords.com/range/"

_hasher = PasswordHasher(time_cost=2, memory_cost=19 * 1024, parallelism=1, hash_len=32, salt_len=16)
# verified against when an account doesn't exist, so a wrong email takes as long as a wrong password
_DUMMY = _hasher.hash("not a real password, only here to spend the same time")


class PasswordRejected(ValueError):
    """The password can't be used; the message says why, in words for the person choosing it."""


def normalize(password: str) -> str:
    return unicodedata.normalize("NFKC", password)


def hash_password(password: str) -> str:
    return _hasher.hash(normalize(password))


def verify(stored_hash: str | None, password: str) -> bool:
    """True when the password matches. With no stored hash (unknown account) a dummy hash is checked
    instead, so the answer takes the same time either way."""
    try:
        return _hasher.verify(stored_hash or _DUMMY, normalize(password)) and stored_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(stored_hash: str) -> bool:
    try:
        return _hasher.check_needs_rehash(stored_hash)
    except InvalidHashError:
        return True


def breach_count(password: str, fetch=None) -> int | None:
    """How many times the password appears in known breaches (0 = never), or None when the check
    couldn't run (offline). `fetch(prefix) -> response text` is for tests."""
    digest = hashlib.sha1(normalize(password).encode("utf-8"), usedforsecurity=False).hexdigest().upper()  # HIBP's format, not a protection
    prefix, suffix = digest[:5], digest[5:]
    try:
        if fetch is not None:
            text = fetch(prefix)
        else:
            r = net.request("GET", HIBP_RANGE + prefix, headers={"Add-Padding": "true"}, timeout=5, retries=1)
            if not r.ok:
                return None
            text = r.body.decode("utf-8", "replace")
    except (net.NetError, OSError) as e:
        log.warning("breached-password check unavailable: %s", e)
        return None
    for line in text.splitlines():
        tail, _, count = line.strip().partition(":")
        if tail == suffix:
            try:
                return int(count)
            except ValueError:
                return 1
    return 0


def check_new(password: str, *, has_2fa: bool = False, context: tuple[str, ...] = (), fetch=None) -> None:
    """Raise PasswordRejected unless the password is fine to use. `context`: words it mustn't just
    repeat (email, username)."""
    p = normalize(password)
    minimum = MIN_LENGTH_WITH_2FA if has_2fa else MIN_LENGTH
    if len(p) < minimum:
        raise PasswordRejected(f"Use at least {minimum} characters. A few words in a row works well.")
    if len(p) > MAX_LENGTH:
        raise PasswordRejected(f"Use at most {MAX_LENGTH} characters.")
    if not p.strip():
        raise PasswordRejected("A password can't be only spaces.")
    if len(set(p)) < 4:
        raise PasswordRejected("That's too repetitive. Try a few unrelated words.")
    squashed = p.lower().replace(" ", "")
    for word in context:
        w = (word or "").lower().split("@")[0]
        # mostly the username / email name with a little added ("ethangoodman123!")
        if len(w) >= 3 and w in squashed and len(squashed) - len(w) < 8:
            raise PasswordRejected("Don't build your password from your email or username.")
    seen = breach_count(p, fetch=fetch)
    if seen:
        raise PasswordRejected("That password has appeared in a data breach, so attackers try it first. Pick another.")
