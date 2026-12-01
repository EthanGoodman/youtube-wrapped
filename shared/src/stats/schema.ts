/**
 * The tables the stats read, the same as backend/ytw/db.py so the SQL ports word for word. They live only
 * in memory in the person's browser and are rebuilt from their history file each time.
 */

/** Generic tables every platform fills (watches, items, creators, …). */
export const GENERIC_SCHEMA = `
CREATE TABLE watches (
    entry_id      INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,
    video_id      TEXT,
    channel_id    TEXT,
    start_epoch   REAL NOT NULL,
    local_iso     TEXT NOT NULL,
    local_date    TEXT NOT NULL,
    year          INTEGER NOT NULL,
    month         TEXT NOT NULL,
    local_hour    INTEGER NOT NULL,
    local_minute  INTEGER NOT NULL,
    local_dow     INTEGER NOT NULL,
    duration_s    INTEGER,
    est_s         INTEGER NOT NULL,
    max_s         INTEGER,
    est_method    TEXT NOT NULL,
    gap_next_s    REAL,
    session_id    INTEGER NOT NULL,
    bucket        TEXT NOT NULL,
    short_basis   TEXT,
    is_background INTEGER NOT NULL,
    is_live       INTEGER NOT NULL,
    delayed_fix   INTEGER NOT NULL,
    category_id   TEXT,
    published_epoch REAL
);

CREATE TABLE items (
    item_id      TEXT PRIMARY KEY,
    status       TEXT NOT NULL,
    title        TEXT,
    creator_id   TEXT,
    thumb_small  TEXT,
    thumb_large  TEXT,
    duration_s   INTEGER,
    published_at TEXT,
    category_id  TEXT,
    url          TEXT,
    extra        TEXT,
    album_id     TEXT
);
CREATE TABLE creators (
    creator_id       TEXT PRIMARY KEY,
    status           TEXT NOT NULL,
    title            TEXT,
    handle           TEXT,
    avatar_url       TEXT,
    subscriber_count INTEGER,
    item_count       INTEGER,
    country          TEXT,
    created_at       TEXT,
    url              TEXT,
    extra            TEXT
);
CREATE TABLE albums (
    album_id    TEXT PRIMARY KEY,
    title       TEXT,
    creator_id  TEXT,
    cover_small TEXT,
    cover_large TEXT,
    released    TEXT,
    extra       TEXT
);
CREATE TABLE item_genres (item_id TEXT NOT NULL, genre TEXT NOT NULL);
CREATE TABLE item_tags (item_id TEXT NOT NULL, tag TEXT NOT NULL);
CREATE TABLE categories (
    category_id  TEXT PRIMARY KEY,
    title        TEXT NOT NULL
);
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);
`;

/** Indexes, created after the bulk insert (sorting once is much faster than growing them row by row). */
export const GENERIC_INDEXES = `
CREATE INDEX ix_watches_date    ON watches(local_date, is_background, bucket, est_s, max_s, channel_id, video_id, category_id);
CREATE INDEX ix_watches_epoch   ON watches(start_epoch);
CREATE INDEX ix_watches_channel ON watches(channel_id, local_date);
CREATE INDEX ix_watches_video   ON watches(video_id);
CREATE INDEX ix_watches_session ON watches(session_id);
CREATE INDEX ix_items_creator ON items(creator_id);
`;

export const YOUTUBE_INDEXES = `
CREATE INDEX ix_entries_epoch   ON entries(epoch);
CREATE INDEX ix_entries_kind    ON entries(kind, epoch);
CREATE INDEX ix_entries_video   ON entries(video_id);
CREATE INDEX ix_entries_channel ON entries(channel_id);
CREATE INDEX ix_entries_date    ON entries(local_date);
CREATE INDEX ix_videos_channel ON videos(channel_id);
`;

/** Genre and tag indexes, created after the bulk insert (faster), as the Python build does. */
export const LOOKUP_INDEXES = `
CREATE INDEX IF NOT EXISTS ix_item_genres ON item_genres(item_id, genre);
CREATE INDEX IF NOT EXISTS ix_item_genres_genre ON item_genres(genre, item_id);
CREATE INDEX IF NOT EXISTS ix_item_tags ON item_tags(item_id, tag);
CREATE INDEX IF NOT EXISTS ix_item_tags_tag ON item_tags(tag, item_id);
`;

/**
 * YouTube's own tables: the export's entries (plays, ads and the rest) and the public catalog. Only the
 * columns the stats read are kept.
 */
export const YOUTUBE_SCHEMA = `
CREATE TABLE entries (
    id            INTEGER PRIMARY KEY,
    dedupe_key    TEXT NOT NULL,
    kind          TEXT NOT NULL,
    epoch         REAL NOT NULL,
    local_iso     TEXT NOT NULL,
    local_date    TEXT NOT NULL,
    title         TEXT,
    video_id      TEXT,
    channel_id    TEXT,
    channel_name  TEXT,
    brand_hint    TEXT,
    preroll_for   INTEGER
);

CREATE TABLE videos (
    video_id       TEXT PRIMARY KEY,
    status         TEXT NOT NULL,
    title          TEXT,
    channel_id     TEXT,
    channel_title  TEXT,
    published_at   TEXT,
    duration_raw   TEXT,
    duration_s     INTEGER,
    live           TEXT,
    was_live       INTEGER,
    category_id    TEXT,
    tags           TEXT,
    topics         TEXT,
    thumb_small    TEXT,
    thumb_large    TEXT,
    view_count     INTEGER,
    like_count     INTEGER,
    embed_w        INTEGER,
    embed_h        INTEGER
);

CREATE TABLE channels (
    channel_id        TEXT PRIMARY KEY,
    status            TEXT NOT NULL,
    title             TEXT,
    handle            TEXT,
    avatar_url        TEXT,
    subscriber_count  INTEGER,
    video_count       INTEGER,
    view_count        INTEGER,
    country           TEXT,
    created_at        TEXT,
    topics            TEXT
);
`;
