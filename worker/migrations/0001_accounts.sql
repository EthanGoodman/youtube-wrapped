-- Accounts and sign-in. Same shape as the local accounts.db, minimized for hosting:
-- sessions keep a coarse client label instead of the user agent, the audit log keeps a shortened
-- IP prefix and is cleared after 90 days, and Google identities keep no email.
-- Times are UTC seconds (REAL), as in the Python app.

CREATE TABLE users (
    id                  TEXT PRIMARY KEY CHECK (length(id) = 32),   -- uuid4 hex
    email               TEXT NOT NULL UNIQUE,                       -- lower-cased; login and recovery only, never shown to others
    username            TEXT NOT NULL UNIQUE,                       -- lower-cased, [a-z0-9_.]
    password_hash       TEXT NOT NULL,                              -- Argon2id
    email_verified_at   REAL,
    totp_secret         BLOB,                                       -- AES-GCM sealed; NULL = no 2FA
    totp_pending        BLOB,                                       -- sealed secret during 2FA setup
    totp_last_step      INTEGER,
    created_at          REAL NOT NULL,
    password_changed_at REAL NOT NULL,
    username_chosen     INTEGER NOT NULL DEFAULT 1                  -- 0 = picked for them, ask once
);

CREATE TABLE sessions (
    token_hash   TEXT PRIMARY KEY,                                  -- sha256 of the cookie; the value is never stored
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   REAL NOT NULL,
    last_seen    REAL NOT NULL,
    expires_at   REAL NOT NULL,
    reauth_at    REAL NOT NULL,
    client_label TEXT                                               -- "Chrome · Windows", for the Devices list
);
CREATE INDEX ix_sessions_user ON sessions(user_id);
CREATE INDEX ix_sessions_expires ON sessions(expires_at);

CREATE TABLE email_tokens (
    token_hash  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose     TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
    expires_at  REAL NOT NULL,
    used_at     REAL
);

CREATE TABLE recovery_codes (
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_mac  TEXT NOT NULL,
    used_at   REAL,
    PRIMARY KEY (user_id, code_mac)
);

CREATE TABLE audit (
    id         INTEGER PRIMARY KEY,
    user_id    TEXT,                                                -- kept after deletion as an id only
    event      TEXT NOT NULL,
    at         REAL NOT NULL,
    ip_prefix  TEXT                                                 -- /24 for IPv4, /48 for IPv6; rows deleted after 90 days
);
CREATE INDEX ix_audit_user ON audit(user_id, at);
CREATE INDEX ix_audit_at ON audit(at);

CREATE TABLE identities (                                           -- outside sign-ins linked to an account
    provider   TEXT NOT NULL,                                       -- google
    subject    TEXT NOT NULL,                                       -- the provider's stable id for the person
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    linked_at  REAL NOT NULL,
    PRIMARY KEY (provider, subject)
);
CREATE INDEX ix_identities_user ON identities(user_id);
