/** Click-through detail pages: channel, video, category, genre, year (port of stats/details.py). */
import { type Db, num, type Params, type Value } from "./db";
import { EVER, type Filters, Range, ranked, timeExpr, watchesForTotals, where } from "./common";
import * as evolution from "./evolution";
import * as overview from "./overview";
import * as patterns from "./patterns";
import * as records from "./records";
import { attach, CHANNEL_INFO, VIDEO_INFO } from "./tops";
import * as tops from "./tops";
import { ymd } from "./py";

export function subsetTotals(db: Db, r: Range, f: Filters, joins: string, cond: string, params: Params) {
  const [wSql, p] = where(r, f);
  const row = db.one(`
    SELECT COUNT(*), COUNT(DISTINCT w.video_id), SUM(${timeExpr(f)}), MIN(w.local_date),
           MAX(w.local_date), COUNT(DISTINCT w.local_date)
    FROM ${watchesForTotals(db, r)} w ${joins} WHERE ${wSql} AND ${cond}`, [...p, ...params])!;
  return { videos: num(row[0]), unique_videos: num(row[1]), est_s: num(row[2]), first_watched: row[3] as string | null,
    last_watched: row[4] as string | null, active_days: num(row[5]) };
}

export function subsetMonthly(db: Db, f: Filters, joins: string, cond: string, params: Params) {
  const [wSql, p] = where(EVER, f);
  return db.tuples(`SELECT w.month, COUNT(*), SUM(${timeExpr(f)}) FROM watches w ${joins} `
    + `WHERE ${wSql} AND ${cond} GROUP BY 1 ORDER BY 1`, [...p, ...params])
    .map(([m, n, t]) => ({ month: m as string, count: num(n), time_s: num(t) }));
}

export function subsetClock(db: Db, r: Range, f: Filters, joins: string, cond: string, params: Params) {
  const [wSql, p] = where(r, f);
  const got = new Map(db.tuples(`SELECT w.local_hour, COUNT(*), SUM(${timeExpr(f)}) FROM watches w ${joins} `
    + `WHERE ${wSql} AND ${cond} GROUP BY 1`, [...p, ...params]).map(([h, n, t]) => [h as number, [num(n), num(t)]]));
  return Array.from({ length: 24 }, (_, h) => ({ hour: h, count: got.get(h)?.[0] ?? 0, time_s: got.get(h)?.[1] ?? 0 }));
}

export function topVideosIn(db: Db, r: Range, f: Filters, joins: string, cond: string, params: Params, limit = 20) {
  return attach(db, ranked(db, "w.video_id", r, f, { limit, joins, extraWhere: cond, extraParams: params, compare: false }), VIDEO_INFO);
}

export function topChannelsIn(db: Db, r: Range, f: Filters, joins: string, cond: string, params: Params, limit = 20) {
  return attach(db, ranked(db, "w.channel_id", r, f, { limit, joins, extraWhere: cond, extraParams: params, compare: false }), CHANNEL_INFO);
}

/** The channel's rank among all channels, per year. */
export function channelRankHistory(db: Db, channelId: string, f: Filters) {
  const [wSql, p] = where(EVER, f);
  const order = f.metric === "time" ? `SUM(${timeExpr(f)})` : "COUNT(*)";
  return db.tuples(`
    SELECT year, rnk, n, total FROM (
        SELECT w.year, w.channel_id, COUNT(*) n,
               RANK() OVER (PARTITION BY w.year ORDER BY ${order} DESC) rnk,
               COUNT(*) OVER (PARTITION BY w.year) total
        FROM watches w WHERE ${wSql} AND w.channel_id IS NOT NULL GROUP BY w.year, w.channel_id)
    WHERE channel_id = ? ORDER BY year`, [...p, channelId])
    .map(([y, rk, n, tot]) => ({ year: num(y), rank: num(rk), count: num(n), channels_that_year: num(tot) }));
}

const parse = (s: Value): Record<string, unknown> => JSON.parse((s as string | null) || "{}") as Record<string, unknown>;

export function channel(db: Db, channelId: string, r: Range, f: Filters) {
  const info = db.oneRow("SELECT * FROM creators WHERE creator_id = ?", [channelId]);
  if (!info) return null;
  const extra = parse(info.extra ?? null);
  const [cond, params] = ["w.channel_id = ?", [channelId]];
  return {
    channel: { channel_id: channelId, title: info.title, handle: info.handle, avatar_url: info.avatar_url,
      subscriber_count: info.subscriber_count, video_count: info.item_count, country: info.country,
      created_at: info.created_at, topics: extra.topics ?? [] },
    url: info.url,
    range: r.toDict(),
    in_range: subsetTotals(db, r, f, "", cond, params),
    all_time: subsetTotals(db, EVER, f, "", cond, params),
    top_videos: topVideosIn(db, r, f, "", cond, params),
    monthly: subsetMonthly(db, f, "", cond, params),
    clock: subsetClock(db, r, f, "", cond, params),
    rank_history: channelRankHistory(db, channelId, f),
  };
}

export function video(db: Db, videoId: string) {
  const watches = db.rows(`SELECT w.entry_id, w.local_iso, w.est_s, w.est_method, w.delayed_fix
    FROM watches w WHERE w.video_id = ? ORDER BY w.start_epoch`, [videoId]);
  const i = db.oneRow(`SELECT i.*, cr.title AS creator_title, c.title AS category FROM items i
    LEFT JOIN creators cr ON cr.creator_id = i.creator_id
    LEFT JOIN categories c ON c.category_id = i.category_id
    WHERE i.item_id = ?`, [videoId]);
  if (!i) return null;
  const extra = parse(i.extra ?? null);
  const w0 = db.oneRow("SELECT kind, bucket, short_basis, is_background, is_live FROM watches "
    + "WHERE video_id = ? ORDER BY start_epoch DESC LIMIT 1", [videoId]);
  return {
    video: { video_id: videoId, status: i.status, title: i.title, channel_id: i.creator_id,
      channel_title: i.creator_title || (extra.channel_title ?? null), published_at: i.published_at, duration_s: i.duration_s,
      category_id: i.category_id, category: i.category, thumb_large: i.thumb_large, view_count: extra.view_count ?? null,
      like_count: extra.like_count ?? null, live: extra.live ?? null, tags: extra.tags ?? [], topics: extra.topics ?? [],
      ...(w0 ?? {}) },
    url: i.url,
    watch_count: watches.length,
    total_est_s: watches.reduce((s, w) => s + num(w.est_s), 0),
    watches,
  };
}

export function category(db: Db, categoryId: string, r: Range, f: Filters) {
  const t = db.one("SELECT title FROM categories WHERE category_id = ?", [categoryId]);
  if (!t) return null;
  const [cond, params] = ["w.category_id = ?", [categoryId]];
  return {
    category: { category_id: categoryId, title: t[0] }, range: r.toDict(),
    in_range: subsetTotals(db, r, f, "", cond, params),
    all_time: subsetTotals(db, EVER, f, "", cond, params),
    top_channels: topChannelsIn(db, r, f, "", cond, params),
    top_videos: topVideosIn(db, r, f, "", cond, params),
    monthly: subsetMonthly(db, f, "", cond, params),
    clock: subsetClock(db, r, f, "", cond, params),
  };
}

export function genre(db: Db, topic: string, r: Range, f: Filters) {
  if (!db.one("SELECT 1 FROM item_genres WHERE genre = ? LIMIT 1", [topic])) return null;
  const [joins, cond, params] = ["JOIN item_genres t ON t.item_id = w.video_id", "t.genre = ?", [topic]];
  return {
    genre: { title: topic, url: "https://en.wikipedia.org/wiki/" + topic.replaceAll(" ", "_") },
    range: r.toDict(),
    in_range: subsetTotals(db, r, f, joins, cond, params),
    all_time: subsetTotals(db, EVER, f, joins, cond, params),
    top_channels: topChannelsIn(db, r, f, joins, cond, params),
    top_videos: topVideosIn(db, r, f, joins, cond, params),
    monthly: subsetMonthly(db, f, joins, cond, params),
    clock: subsetClock(db, r, f, joins, cond, params),
  };
}

export function year(db: Db, y: number, f: Filters, today: string) {
  const r = new Range(ymd(y, 1, 1), ymd(y, 12, 31), String(y));
  return {
    year: y,
    overview: overview.overview(db, r, f),
    top_channels: tops.topChannels(db, r, f, 10),
    top_videos: tops.topVideos(db, r, f, 10),
    top_categories: tops.topCategories(db, r, f, 10),
    top_genres: tops.topGenres(db, r, f, 10),
    new_discoveries: evolution.newDiscoveries(db, r, f, 10),
    monthly: patterns.monthly(db, r, f),
    clock: patterns.clock(db, r, f),
    records: records.records(db, r, f, today),
  };
}
