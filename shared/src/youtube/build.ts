/**
 * Build the stats tables for YouTube from a person's history file and the public catalog, in memory, the
 * way the Python app's ingest + build do (connectors/youtube: ingest, preroll, watchtime, lookups).
 */
import type { SqlJsStatic } from "sql.js";
import type { Event, HistoryFile, Label, Play } from "../records";
import { Db, type Params, type Value } from "../stats/db";
import { localIso } from "../stats/py";
import { GENERIC_INDEXES, GENERIC_SCHEMA, LOOKUP_INDEXES, YOUTUBE_INDEXES, YOUTUBE_SCHEMA } from "../stats/schema";
import type { CatalogLookup } from "./catalog";
import { compute, findPrerolls, type Raw, WATCH_CONFIG, type WatchConfig } from "./watchtime";

interface Entry {
  id: number;
  kind: string;
  epoch: number;
  offset: number;
  day: string;
  title: string | null;
  video_id: string | null;
  channel_id: string | null;
  channel_name: string | null;
  brand_hint: string | null;
}

function playKind(p: Play): string {
  return p.flags.includes("music") ? "music" : p.flags.includes("unavailable") ? "unavailable" : "video";
}

/** Plays and events back in one timeline, oldest first (events first on an exact tie). */
export function entriesOf(history: HistoryFile): Entry[] {
  const labels: Record<string, Label> = history.labels;
  type Tagged = { epoch: number; order: number; make: (id: number) => Entry };
  const all: Tagged[] = [];
  history.events.forEach((e: Event, i) => all.push({
    epoch: e.started_at ?? 0, order: i, make: (id) => {
      const label = e.item_id ? labels[e.item_id] : undefined;
      return {
        id, kind: e.kind, epoch: e.started_at ?? 0, offset: e.tz_offset_min ?? 0, day: e.day,
        title: e.kind === "ad_click" ? e.title : e.kind === "ad" ? label?.title ?? null : null,
        video_id: e.item_id, channel_id: null, channel_name: null, brand_hint: e.brand,
      };
    },
  }));
  const nEvents = all.length;
  history.plays.forEach((p: Play, i) => all.push({
    epoch: p.started_at ?? 0, order: nEvents + i, make: (id) => {
      const label = labels[p.item_id];
      return {
        id, kind: playKind(p), epoch: p.started_at ?? 0, offset: p.tz_offset_min ?? 0, day: p.day,
        title: label?.title ?? null, video_id: p.item_id, channel_id: label?.creator_id ?? null,
        channel_name: label?.creator ?? null, brand_hint: null,
      };
    },
  }));
  all.sort((a, b) => a.epoch - b.epoch || a.order - b.order);
  return all.map((t, i) => t.make(i + 1));
}

/** Lowercase, trim, dedupe; drop the channel's own name, numbers, 1-char and stop tags (lookups.clean_tags). */
export function cleanTags(tags: string[], channelTitle: string | null, stopwords: ReadonlySet<string>): string[] {
  const key = (s: string) => s.replace(/[^0-9a-z]+/g, "");
  const chan = key((channelTitle ?? "").toLowerCase());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = raw.toLowerCase().trim().replace(/^#+|#+$/g, "").replace(/\s+/g, " ");
    const k = key(t);
    if (k.length < 2 || /^\d+$/.test(k) || stopwords.has(t) || (chan && k === chan) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

const ITEMS_SQL = `
INSERT INTO items (item_id, status, title, creator_id, thumb_small, thumb_large, duration_s,
                   published_at, category_id, url, extra)
SELECT w.video_id,
       CASE WHEN v.status IS NULL THEN 'unknown' ELSE v.status END,
       COALESCE(v.title, (SELECT e.title FROM entries e WHERE e.video_id = w.video_id AND e.title IS NOT NULL
                          ORDER BY e.epoch DESC LIMIT 1)),
       w.channel_id, v.thumb_small, v.thumb_large, v.duration_s, v.published_at, v.category_id,
       'https://www.youtube.com/watch?v=' || w.video_id,
       CASE WHEN v.status = 'ok' THEN json_object(
           'view_count', v.view_count, 'like_count', v.like_count, 'live', v.live,
           'channel_title', v.channel_title,
           'tags', json(COALESCE(v.tags, '[]')), 'topics', json(COALESCE(v.topics, '[]'))) END
FROM (SELECT video_id, MAX(channel_id) AS channel_id FROM watches
      WHERE video_id IS NOT NULL GROUP BY video_id) w
LEFT JOIN videos v ON v.video_id = w.video_id`;

const CREATORS_SQL = `
INSERT INTO creators (creator_id, status, title, handle, avatar_url, subscriber_count, item_count,
                      country, created_at, url, extra)
SELECT ids.cid,
       CASE WHEN c.status IS NULL THEN 'unknown' ELSE c.status END,
       COALESCE(c.title, (SELECT MAX(e.channel_name) FROM entries e WHERE e.channel_id = ids.cid)),
       c.handle, c.avatar_url, c.subscriber_count, c.video_count, c.country, c.created_at,
       'https://www.youtube.com/channel/' || ids.cid,
       json_object('topics', json(COALESCE(c.topics, '[]')))
FROM (SELECT DISTINCT channel_id AS cid FROM watches WHERE channel_id IS NOT NULL) ids
LEFT JOIN channels c ON c.channel_id = ids.cid`;

const LOAD_SQL = `
SELECT e.id, e.kind, e.epoch, e.video_id, e.channel_id, e.channel_name,
       COALESCE(v.title, e.title), v.duration_s, v.live, v.was_live, v.embed_w, v.embed_h,
       v.tags, v.category_id, v.published_at
FROM entries e
LEFT JOIN videos v ON v.video_id = e.video_id AND v.status = 'ok'
WHERE e.kind IN ('ad', 'video', 'unavailable', 'music')
ORDER BY e.epoch, e.id`;

const json = (v: unknown): string => JSON.stringify(v);

const VIDEO_COLS = ["video_id", "status", "title", "channel_id", "channel_title", "published_at", "duration_raw", "duration_s", "live",
  "was_live", "category_id", "tags", "topics", "thumb_small", "thumb_large", "view_count", "like_count", "embed_w", "embed_h"];
const CHANNEL_COLS = ["channel_id", "status", "title", "handle", "avatar_url", "subscriber_count", "video_count", "view_count", "country",
  "created_at", "topics"];
const WATCH_COLS = ["entry_id", "kind", "video_id", "channel_id", "start_epoch", "local_iso", "local_date", "year", "month", "local_hour",
  "local_minute", "local_dow", "duration_s", "est_s", "max_s", "est_method", "gap_next_s", "session_id", "bucket", "short_basis",
  "is_background", "is_live", "delayed_fix", "category_id", "published_epoch"];

export interface BuildOptions {
  config?: WatchConfig;
  /** Stamped as meta.built_at; defaults to now. */
  builtAt?: string;
  timeZone?: string;
}

/** A fresh in-memory database with everything the YouTube stats read. */
export function buildYouTube(SQL: SqlJsStatic, history: HistoryFile, catalog: Pick<CatalogLookup, "videos" | "channels" | "categories">,
  opts: BuildOptions = {}): Db {
  if (history.app !== "youtube") throw new Error("not a YouTube history file");
  const c = opts.config ?? WATCH_CONFIG;
  const db = new Db(new SQL.Database());
  // a throwaway in-memory copy: no rollback journal needed
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;");
  db.exec(GENERIC_SCHEMA + YOUTUBE_SCHEMA);
  db.exec("BEGIN");

  // entries
  const entries = entriesOf(history);
  db.insertRows("entries", ["id", "dedupe_key", "kind", "epoch", "local_iso", "local_date", "title", "video_id", "channel_id",
    "channel_name", "brand_hint"], entries.map((e) => {
    const iso = localIso(e.epoch, e.offset);
    return [e.id, `${iso}|${e.title ?? e.video_id ?? ""}`, e.kind, e.epoch, iso, e.day, e.title, e.video_id,
      e.channel_id, e.channel_name, e.brand_hint];
  }));

  // the catalog
  db.insertRows("videos", VIDEO_COLS,
    Object.entries(catalog.videos).map(([id, v]) => [id, v.status, v.title, v.channel_id, v.channel_title, v.published_at,
      v.duration_raw, v.duration_s, v.live, v.was_live, v.category_id, json(v.tags ?? []), json(v.topics ?? []),
      v.thumb_small, v.thumb_large, v.view_count, v.like_count, v.embed_w, v.embed_h]));
  db.insertRows("channels", CHANNEL_COLS,
    Object.entries(catalog.channels).map(([id, ch]) => [id, ch.status, ch.title, ch.handle, ch.avatar_url,
      ch.subscriber_count, ch.video_count, ch.view_count, ch.country, ch.created_at, json(ch.topics ?? [])]));
  db.insertRows("categories", ["category_id", "title"], Object.entries(catalog.categories).map(([id, t]) => [id, t]));

  db.exec(YOUTUBE_INDEXES);

  // pre-roll ads
  const order = db.tuples("SELECT id, kind, epoch FROM entries ORDER BY epoch, id")
    .map(([id, kind, epoch]) => ({ id: id as number, kind: kind as string, epoch: epoch as number }));
  db.exec("CREATE TEMP TABLE prerolls (ad INTEGER PRIMARY KEY, video INTEGER)");
  db.insertRows("prerolls", ["ad", "video"], [...findPrerolls(order, c.preroll_window_s)]);
  db.exec("UPDATE entries SET preroll_for = p.video FROM prerolls p WHERE entries.id = p.ad; DROP TABLE prerolls");

  // watches
  const raws: Raw[] = db.tuples(LOAD_SQL).map((t: Value[]) => {
    const [id, kind, epoch, vid, cid, cname, title, dur, live, wasLive, ew, eh, tags, cat, pub] = t;
    if (kind === "ad") return { entry_id: id as number, kind: "ad", epoch: epoch as number };
    return {
      entry_id: id as number, kind: kind as string, epoch: epoch as number, video_id: vid as string | null,
      channel_id: cid as string | null, channel_name: cname as string | null, title: title as string | null,
      duration_s: dur as number | null, live: live as string | null, was_live: (wasLive as number | null) ?? 0,
      embed_w: ew as number | null, embed_h: eh as number | null, tags: tags ? JSON.parse(tags as string) as string[] : [],
      category_id: cat as string | null, published_at: pub as string | null,
    };
  });
  const offsetOf = new Map(entries.map((e) => [e.id, e.offset]));
  db.insertRows("watches", WATCH_COLS, compute(raws, c).map((w): Params => {
    const iso = localIso(w.start_epoch, offsetOf.get(w.start_entry) ?? 0);
    const d = iso.slice(0, 10);
    const hour = +iso.slice(11, 13);
    const minute = +iso.slice(14, 16);
    const dow = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
    return [w.entry_id, w.kind, w.video_id, w.channel_id, w.start_epoch, iso, d, +d.slice(0, 4), d.slice(0, 7), hour,
      hour * 60 + minute, dow, w.duration_s, w.est_s, w.max_s, w.est_method, w.gap_next_s, w.session_id, w.bucket,
      w.short_basis, w.is_background, w.is_live, w.delayed_fix, w.category_id, w.published_epoch];
  }));

  db.exec(GENERIC_INDEXES);

  // items, creators, genres, tags
  db.exec(ITEMS_SQL + ";" + CREATORS_SQL);
  const genres: Params[] = [];
  const tags: [string, string][] = [];
  const stop = new Set(c.tag_stopwords);
  for (const [vid, tp, tg, chan] of db.tuples("SELECT v.video_id, v.topics, v.tags, v.channel_title FROM videos v "
    + "WHERE v.status='ok' AND v.video_id IN (SELECT video_id FROM watches)")) {
    for (const t of JSON.parse((tp as string | null) || "[]") as string[]) genres.push([vid as string, t]);
    for (const t of cleanTags(JSON.parse((tg as string | null) || "[]") as string[], chan as string | null, stop)) tags.push([vid as string, t]);
  }
  db.insertRows("item_genres", ["item_id", "genre"], genres);
  const perTag = new Map<string, number>();
  for (const [, t] of tags) perTag.set(t, (perTag.get(t) ?? 0) + 1);
  db.insertRows("item_tags", ["item_id", "tag"], tags.filter(([, t]) => perTag.get(t)! >= c.tag_min_videos));
  db.exec(LOOKUP_INDEXES);

  db.setMeta("built_at", opts.builtAt ?? new Date().toISOString());
  if (opts.timeZone) db.setMeta("timezone", opts.timeZone);
  db.exec("COMMIT");
  db.exec("ANALYZE");
  return db;
}
