-- Game platforms linked to an account. Steam is linked through Steam's own sign-in, and its SteamID is the one
-- platform account id kept (it's what Steam's sign-in returns, and what refreshing the library needs). The server
-- checks each linked library once a day near the person's midnight (time_zone), so the growth between two
-- days' checks is that day's play.
CREATE TABLE game_links (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app         TEXT NOT NULL CHECK (app IN ('steam')),
    account_id  TEXT NOT NULL,
    time_zone   TEXT NOT NULL,
    linked_at   REAL NOT NULL,
    synced_at   REAL,
    next_sync   REAL NOT NULL,              -- when the nightly check is due
    last_error  TEXT,                       -- a short reason the last check failed (no personal data)
    details     TEXT NOT NULL DEFAULT '{}', -- {game id: lifetime minutes when its achievements were last fetched}
    PRIMARY KEY (user_id, app)
);
CREATE INDEX ix_game_links_due ON game_links(app, next_sync);
-- one platform account belongs to one person here
CREATE UNIQUE INDEX ux_game_links_account ON game_links(app, account_id);

-- the earlier placeholder for the same thing (never used): game_links replaces it
DROP TABLE steam_links;
