-- The shared title catalog, per-user imports and precomputed summaries.
-- Full history is NOT here: it's one minimized file per user and app in R2
-- (history/<user_id>/<app>.json.gz). Summaries only make pages fast; the R2 file is the truth.

-- Public facts about titles, shared by everyone, keyed by public ids (TMDB id, YouTube video id,
-- Spotify track URI, Steam appid...). Never anything about who watched them.
CREATE TABLE catalog (
    app         TEXT NOT NULL,
    item_id     TEXT NOT NULL,
    kind        TEXT NOT NULL,          -- show | episode | movie | video | channel | track | album | artist | game
    parent_id   TEXT,                   -- episode -> show, track -> album, video -> channel
    title       TEXT NOT NULL,
    subtitle    TEXT,
    image       TEXT,
    runtime_s   INTEGER,
    released    TEXT,                   -- YYYY-MM-DD when known
    genres      TEXT NOT NULL DEFAULT '[]',
    extra       TEXT NOT NULL DEFAULT '{}',   -- per-app details (season/episode numbers, studios...)
    updated_at  REAL NOT NULL,
    PRIMARY KEY (app, item_id)
);
CREATE INDEX ix_catalog_parent ON catalog(app, parent_id);

-- One import or sign-in fetch. No file names; the hash spots the same file imported twice.
CREATE TABLE imports (
    id           INTEGER PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app          TEXT NOT NULL,
    imported_at  REAL NOT NULL,
    rows         INTEGER NOT NULL,
    route        TEXT NOT NULL CHECK (route IN ('export', 'sign_in')),
    file_sha256  TEXT
);
CREATE INDEX ix_imports_user_app ON imports(user_id, app, imported_at);

-- Precomputed numbers per user, app and period (lifetime, 2026, ...), recomputed on import.
CREATE TABLE summaries (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app          TEXT NOT NULL,
    period       TEXT NOT NULL,
    data         TEXT NOT NULL,         -- JSON: hours, top lists, patterns
    computed_at  REAL NOT NULL,
    PRIMARY KEY (user_id, app, period)
);

-- SteamID64: the one platform account id kept, because refreshing Steam needs it and it is what
-- Sign in through Steam returns.
CREATE TABLE steam_links (
    user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    steamid64  TEXT NOT NULL UNIQUE CHECK (length(steamid64) = 17),
    linked_at  REAL NOT NULL
);
