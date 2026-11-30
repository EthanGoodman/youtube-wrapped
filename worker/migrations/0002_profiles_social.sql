-- Profiles and friends, as in the local accounts.db. Avatars live in R2 (avatars/<name>.webp).

CREATE TABLE profiles (
    user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name       TEXT,
    bio                TEXT,
    avatar             TEXT,                                        -- file name under avatars/ in R2
    account_private    INTEGER NOT NULL DEFAULT 0,
    banner_apps        TEXT NOT NULL DEFAULT '[]',                  -- up to 3 app ids
    favorites          TEXT NOT NULL DEFAULT '[]',                  -- the top shelf
    apps               TEXT NOT NULL DEFAULT '[]',                  -- app hours, as last saved from their shelf
    years              TEXT NOT NULL DEFAULT '[]',                  -- [{year, hours, by_app}]
    visibility         TEXT NOT NULL DEFAULT '{}',                  -- per section and per app
    taste              TEXT NOT NULL DEFAULT '{}',                  -- top 25 per kind, for matching
    discoverable       INTEGER NOT NULL DEFAULT 1,                  -- "Show me in Explore"
    leaderboard_public INTEGER NOT NULL DEFAULT 0,                  -- Everyone leaderboard, opt-in
    hidden_apps        TEXT NOT NULL DEFAULT '[]',                  -- only the owner sees this
    updated_at         REAL NOT NULL
);

CREATE TABLE friend_requests (
    from_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    PRIMARY KEY (from_id, to_id),
    CHECK (from_id <> to_id)
);
CREATE INDEX ix_friend_requests_to ON friend_requests(to_id);

CREATE TABLE friends (
    a      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,       -- the smaller id
    b      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    since  REAL NOT NULL,
    PRIMARY KEY (a, b),
    CHECK (a < b)
);
CREATE INDEX ix_friends_b ON friends(b);

CREATE TABLE blocks (
    blocker     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    PRIMARY KEY (blocker, blocked)
);
CREATE INDEX ix_blocks_blocked ON blocks(blocked);
