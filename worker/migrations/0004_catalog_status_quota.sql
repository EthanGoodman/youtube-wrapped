-- The catalog also remembers items an API returned nothing for (deleted or private), so they aren't
-- asked for again until the row expires. Those rows have status 'missing' and no title.
-- YouTube's terms allow keeping API data for 30 days: a daily job deletes older YouTube rows.

CREATE TABLE catalog_new (
    app         TEXT NOT NULL,
    item_id     TEXT NOT NULL,
    kind        TEXT NOT NULL,          -- show | episode | movie | video | channel | category | track | album | artist | game
    status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'missing')),
    parent_id   TEXT,                   -- episode -> show, track -> album, video -> channel
    title       TEXT,                   -- NULL only when status = 'missing'
    subtitle    TEXT,
    image       TEXT,
    runtime_s   INTEGER,
    released    TEXT,                   -- YYYY-MM-DD when known
    genres      TEXT NOT NULL DEFAULT '[]',
    extra       TEXT NOT NULL DEFAULT '{}',   -- per-app details
    updated_at  REAL NOT NULL,
    PRIMARY KEY (app, item_id, kind),
    CHECK (status = 'missing' OR title IS NOT NULL)
);
INSERT INTO catalog_new (app, item_id, kind, parent_id, title, subtitle, image, runtime_s, released, genres, extra, updated_at)
    SELECT app, item_id, kind, parent_id, title, subtitle, image, runtime_s, released, genres, extra, updated_at FROM catalog;
DROP TABLE catalog;
ALTER TABLE catalog_new RENAME TO catalog;
CREATE INDEX ix_catalog_parent ON catalog(app, parent_id);
CREATE INDEX ix_catalog_age ON catalog(app, updated_at);

-- API units spent per quota day (YouTube resets at midnight Pacific), so lookups stop before the limit.
CREATE TABLE api_quota (
    api    TEXT NOT NULL,
    day    TEXT NOT NULL,
    units  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (api, day)
);
