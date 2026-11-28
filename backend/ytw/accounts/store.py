"""The accounts database (data/accounts.db): users, sessions, one-time email tokens, recovery codes and
an audit log. Every query is parameterized. Nothing here decides who may see what (authz.py does)."""
from __future__ import annotations

import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
    id                  TEXT PRIMARY KEY,
    email               TEXT NOT NULL UNIQUE,      -- lower-cased
    username            TEXT NOT NULL UNIQUE,      -- lower-cased, [a-z0-9_.]
    password_hash       TEXT NOT NULL,
    email_verified_at   REAL,
    totp_secret         BLOB,                      -- AES-GCM sealed; NULL = no 2FA
    totp_pending        BLOB,                      -- sealed secret during 2FA setup, before it's confirmed
    totp_last_step      INTEGER,
    created_at          REAL NOT NULL,
    password_changed_at REAL NOT NULL,
    username_chosen     INTEGER NOT NULL DEFAULT 1    -- 0 = picked for them (Google sign-up), ask once
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,                  -- sha256 of the cookie value; the value itself is never stored
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    last_seen   REAL NOT NULL,
    expires_at  REAL NOT NULL,                     -- absolute limit
    reauth_at   REAL NOT NULL,                     -- last time the password was typed (for sensitive actions)
    user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS email_tokens (
    token_hash  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose     TEXT NOT NULL,                     -- verify | reset
    expires_at  REAL NOT NULL,
    used_at     REAL
);
CREATE TABLE IF NOT EXISTS recovery_codes (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_mac   TEXT NOT NULL,
    used_at    REAL,
    PRIMARY KEY (user_id, code_mac)
);
CREATE TABLE IF NOT EXISTS audit (
    id       INTEGER PRIMARY KEY,
    user_id  TEXT,                                 -- kept after deletion as an id only
    event    TEXT NOT NULL,
    at       REAL NOT NULL,
    ip       TEXT                                  -- shortened: /24 for IPv4, /48 for IPv6
);
CREATE INDEX IF NOT EXISTS ix_audit_user ON audit(user_id, at);
CREATE TABLE IF NOT EXISTS identities (                  -- outside sign-ins linked to an account
    provider  TEXT NOT NULL,                             -- google
    subject   TEXT NOT NULL,                             -- the provider's stable id for the person
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email     TEXT,
    linked_at REAL NOT NULL,
    PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS ix_identities_user ON identities(user_id);
"""


@dataclass
class User:
    id: str
    email: str
    username: str
    password_hash: str
    email_verified_at: float | None
    totp_secret: bytes | None
    totp_pending: bytes | None
    totp_last_step: int | None
    created_at: float
    password_changed_at: float
    username_chosen: int = 1

    @property
    def has_2fa(self) -> bool:
        return self.totp_secret is not None


@dataclass
class Session:
    token_hash: str
    user_id: str
    created_at: float
    last_seen: float
    expires_at: float
    reauth_at: float
    user_agent: str | None


class Store:
    def __init__(self, path: Path | str):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        with self.lock:
            if str(path) != ":memory:":
                self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.executescript(SCHEMA)
            cols = {r[1] for r in self.conn.execute("PRAGMA table_info(users)")}
            if "username_chosen" not in cols:          # databases made before this column existed
                self.conn.execute("ALTER TABLE users ADD COLUMN username_chosen INTEGER NOT NULL DEFAULT 1")

    def _one(self, sql: str, args: tuple = ()) -> sqlite3.Row | None:
        with self.lock:
            return self.conn.execute(sql, args).fetchone()

    def _run(self, sql: str, args: tuple = ()) -> int:
        with self.lock:
            return self.conn.execute(sql, args).rowcount

    # -- users ---------------------------------------------------------------------------------
    def create_user(self, email: str, username: str, password_hash: str, chosen: bool = True) -> User:
        now = time.time()
        uid = uuid.uuid4().hex
        with self.lock:
            self.conn.execute("INSERT INTO users (id, email, username, password_hash, created_at, password_changed_at, username_chosen) "
                              "VALUES (?,?,?,?,?,?,?)", (uid, email, username, password_hash, now, now, int(chosen)))
        return self.user(uid)

    def user(self, user_id: str) -> User | None:
        r = self._one("SELECT * FROM users WHERE id = ?", (user_id,))
        return User(**dict(r)) if r else None

    def user_by_login(self, login: str) -> User | None:
        """By email or username (both stored lower-cased)."""
        r = self._one("SELECT * FROM users WHERE email = ? OR username = ?", (login, login))
        return User(**dict(r)) if r else None

    def taken(self, email: str, username: str) -> tuple[bool, bool]:
        e = self._one("SELECT 1 FROM users WHERE email = ?", (email,)) is not None
        u = self._one("SELECT 1 FROM users WHERE username = ?", (username,)) is not None
        return e, u

    def set_username(self, user_id: str, username: str) -> bool:
        """False if someone else has it (the UNIQUE constraint decides, so two people can't race to it)."""
        try:
            self._run("UPDATE users SET username = ?, username_chosen = 1 WHERE id = ?", (username, user_id))
            return True
        except sqlite3.IntegrityError:
            return False

    def set_password(self, user_id: str, password_hash: str) -> None:
        self._run("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?", (password_hash, time.time(), user_id))

    def rehash(self, user_id: str, password_hash: str) -> None:
        self._run("UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user_id))

    def mark_verified(self, user_id: str) -> None:
        self._run("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", (time.time(), user_id))

    def set_totp(self, user_id: str, *, secret: bytes | None = None, pending: bytes | None = None,
                 last_step: int | None = None, clear: bool = False) -> None:
        with self.lock:
            if clear:
                self.conn.execute("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?", (user_id,))
                self.conn.execute("DELETE FROM recovery_codes WHERE user_id = ?", (user_id,))
                return
            if pending is not None:
                self.conn.execute("UPDATE users SET totp_pending = ? WHERE id = ?", (pending, user_id))
            if secret is not None:
                self.conn.execute("UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_last_step = ? WHERE id = ?",
                                  (secret, last_step, user_id))
            elif last_step is not None:
                self.conn.execute("UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)",
                                  (last_step, user_id, last_step))

    def delete_user(self, user_id: str) -> None:
        self._run("DELETE FROM users WHERE id = ?", (user_id,))

    # -- sessions ------------------------------------------------------------------------------
    def add_session(self, token_hash: str, user_id: str, lifetime_s: float, user_agent: str | None) -> None:
        now = time.time()
        self._run("INSERT INTO sessions VALUES (?,?,?,?,?,?,?)",
                  (token_hash, user_id, now, now, now + lifetime_s, now, (user_agent or "")[:200]))

    def session(self, token_hash: str) -> Session | None:
        r = self._one("SELECT * FROM sessions WHERE token_hash = ?", (token_hash,))
        return Session(**dict(r)) if r else None

    def touch(self, token_hash: str, reauth: bool = False) -> None:
        now = time.time()
        if reauth:
            self._run("UPDATE sessions SET last_seen = ?, reauth_at = ? WHERE token_hash = ?", (now, now, token_hash))
        else:
            self._run("UPDATE sessions SET last_seen = ? WHERE token_hash = ?", (now, token_hash))

    def end_session(self, token_hash: str) -> None:
        self._run("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def end_sessions(self, user_id: str, keep: str | None = None) -> int:
        return self._run("DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?", (user_id, keep))

    def sessions_of(self, user_id: str) -> list[Session]:
        with self.lock:
            rows = self.conn.execute("SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC", (user_id,)).fetchall()
        return [Session(**dict(r)) for r in rows]

    def purge_expired(self, idle_s: float) -> None:
        now = time.time()
        with self.lock:
            self.conn.execute("DELETE FROM sessions WHERE expires_at < ? OR last_seen < ?", (now, now - idle_s))
            self.conn.execute("DELETE FROM email_tokens WHERE expires_at < ? OR used_at IS NOT NULL", (now - 86400,))

    # -- one-time email tokens -----------------------------------------------------------------
    def add_email_token(self, token_hash: str, user_id: str, purpose: str, lifetime_s: float) -> None:
        with self.lock:
            # one live link per purpose: a new email cancels the older one
            self.conn.execute("DELETE FROM email_tokens WHERE user_id = ? AND purpose = ?", (user_id, purpose))
            self.conn.execute("INSERT INTO email_tokens VALUES (?,?,?,?,NULL)", (token_hash, user_id, purpose, time.time() + lifetime_s))

    def use_email_token(self, token_hash: str, purpose: str) -> str | None:
        """The user id if the token is real, unused, unexpired and for this purpose; marks it used."""
        with self.lock:
            r = self.conn.execute("SELECT user_id FROM email_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL "
                                  "AND expires_at > ?", (token_hash, purpose, time.time())).fetchone()
            if not r:
                return None
            self.conn.execute("UPDATE email_tokens SET used_at = ? WHERE token_hash = ?", (time.time(), token_hash))
            return r["user_id"]

    # -- recovery codes ------------------------------------------------------------------------
    def set_recovery_codes(self, user_id: str, macs: list[str]) -> None:
        with self.lock:
            self.conn.execute("DELETE FROM recovery_codes WHERE user_id = ?", (user_id,))
            self.conn.executemany("INSERT INTO recovery_codes VALUES (?,?,NULL)", [(user_id, m) for m in macs])

    def use_recovery_code(self, user_id: str, mac: str) -> bool:
        return self._run("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_mac = ? AND used_at IS NULL",
                         (time.time(), user_id, mac)) == 1

    def recovery_left(self, user_id: str) -> int:
        r = self._one("SELECT COUNT(*) FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", (user_id,))
        return r[0] if r else 0

    # -- outside sign-ins ----------------------------------------------------------------------
    def identity_user(self, provider: str, subject: str) -> str | None:
        r = self._one("SELECT user_id FROM identities WHERE provider = ? AND subject = ?", (provider, subject))
        return r["user_id"] if r else None

    def link_identity(self, provider: str, subject: str, user_id: str, email: str | None) -> None:
        self._run("INSERT INTO identities VALUES (?,?,?,?,?)", (provider, subject, user_id, email, time.time()))

    def unlink_identity(self, provider: str, user_id: str) -> int:
        return self._run("DELETE FROM identities WHERE provider = ? AND user_id = ?", (provider, user_id))

    def identities_of(self, user_id: str) -> list[dict]:
        with self.lock:
            rows = self.conn.execute("SELECT provider, email, linked_at FROM identities WHERE user_id = ?", (user_id,)).fetchall()
        return [dict(r) for r in rows]

    # -- audit ---------------------------------------------------------------------------------
    def audit(self, user_id: str | None, event: str, ip: str | None) -> None:
        self._run("INSERT INTO audit (user_id, event, at, ip) VALUES (?,?,?,?)", (user_id, event, time.time(), ip))

    def audit_of(self, user_id: str, limit: int = 20) -> list[dict]:
        with self.lock:
            rows = self.conn.execute("SELECT event, at, ip FROM audit WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?",
                                     (user_id, limit)).fetchall()
        return [dict(r) for r in rows]
