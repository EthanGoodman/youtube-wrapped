/** Ranked top lists: channels, videos, categories, genres, tags, artists, songs (port of stats/tops.py). */
import type { Db, Row } from "./db";
import { Filters, NAMELESS_SHOW, type Range, type RankedItem, ranked } from "./common";

/** Merge extra columns (looked up by key) into ranked items. `{ph}` in the SQL becomes the placeholders. */
export function attach<T extends { key: string }>(db: Db, items: T[], sql: string): (T & Row)[] {
  if (!items.length) return items as (T & Row)[];
  const keys = items.map((i) => i.key);
  const info = new Map<string, Row>();
  for (const row of db.rows(sql.replace("{ph}", keys.map(() => "?").join(",")), keys)) {
    const { k, ...rest } = row;
    info.set(String(k), rest);
  }
  for (const i of items) Object.assign(i, info.get(i.key) ?? {});
  return items as (T & Row)[];
}

export const CHANNEL_INFO = `
SELECT ch.k AS k, cr.title, cr.avatar_url, cr.subscriber_count, cr.handle,
       ch.first_watched, ch.last_watched
FROM (SELECT channel_id AS k, MIN(local_date) AS first_watched, MAX(local_date) AS last_watched
      FROM watches WHERE channel_id IN ({ph}) GROUP BY channel_id) ch
LEFT JOIN creators cr ON cr.creator_id = ch.k`;

export const VIDEO_INFO = `
SELECT w.video_id AS k, i.title, i.thumb_small AS thumb, i.duration_s, w.channel_id,
       cr.title AS channel, MIN(w.local_date) AS first_watched, MAX(w.local_date) AS last_watched,
       w.bucket, MAX(w.kind) AS kind
FROM watches w
LEFT JOIN items i ON i.item_id = w.video_id
LEFT JOIN creators cr ON cr.creator_id = w.channel_id
WHERE w.video_id IN ({ph}) GROUP BY w.video_id`;

export function topChannels(db: Db, r: Range, f: Filters, limit = 50) {
  let items = ranked(db, "w.channel_id", r, f, { limit: limit + 1 });
  if (items.some((i) => i.key === NAMELESS_SHOW)) {
    items = items.filter((i) => i.key !== NAMELESS_SHOW);
    items.forEach((i, n) => {
      i.rank = n + 1;
      i.rank_change = i.prev_rank ? i.prev_rank - (n + 1) : null;
    });
  }
  const out = attach(db, items.slice(0, limit), CHANNEL_INFO);
  attach(db, out.filter((i) => !("title" in i)),
    "SELECT creator_id AS k, title, avatar_url, subscriber_count, handle FROM creators WHERE creator_id IN ({ph})");
  return out;
}

export function topVideos(db: Db, r: Range, f: Filters, limit = 50) {
  const items = ranked(db, "w.video_id", r, f, { limit, extraWhere: `COALESCE(w.channel_id, '') != '${NAMELESS_SHOW}'` });
  const out = attach(db, items, VIDEO_INFO);
  attach(db, out.filter((i) => !("title" in i)),
    "SELECT item_id AS k, title, thumb_small AS thumb, duration_s, creator_id AS channel_id FROM items WHERE item_id IN ({ph})");
  return out;
}

export function topCategories(db: Db, r: Range, f: Filters, limit = 30) {
  return attach(db, ranked(db, "w.category_id", r, f, { limit }),
    "SELECT category_id AS k, title FROM categories WHERE category_id IN ({ph})");
}

function titled(items: RankedItem[]) {
  for (const i of items) i.title = i.key;
  return items;
}

export function topGenres(db: Db, r: Range, f: Filters, limit = 30) {
  return titled(ranked(db, "t.genre", r, f, { limit, joins: "JOIN item_genres t ON t.item_id = pv.video_id", preAggregateByVideo: true }));
}

export function topTags(db: Db, r: Range, f: Filters, limit = 50) {
  return titled(ranked(db, "t.tag", r, f, { limit, joins: "JOIN item_tags t ON t.item_id = pv.video_id", preAggregateByVideo: true }));
}

/** YouTube Music artists: music watches grouped by channel ('Artist - Topic' -> 'Artist'). */
export function topArtists(db: Db, r: Range, f: Filters, limit = 50) {
  const items = attach(db, ranked(db, "w.channel_id", r, f.with({ buckets: ["music"] }), { limit }), CHANNEL_INFO);
  for (const i of items) {
    const t = typeof i.title === "string" ? i.title : "";
    if (t.endsWith(" - Topic")) i.title = t.slice(0, -" - Topic".length);
  }
  return items;
}

export function topSongs(db: Db, r: Range, f: Filters, limit = 50) {
  return attach(db, ranked(db, "w.video_id", r, f.with({ buckets: ["music"] }), { limit }), VIDEO_INFO);
}
