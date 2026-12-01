/**
 * Build the stats tables for Netflix from a person's history file and TMDB's matches, in memory, the way the
 * Python app's connectors/netflix/ingest.py build() does: watches (exact lengths from the full export, the
 * episode's or movie's runtime for the dates-only quick download), items, creators (shows), genres, and every
 * episode of each matched show (catalog_episodes) for show progress and the episode checklist.
 */
import type { SqlJsStatic } from "sql.js";
import type { HistoryFile } from "../records";
import { Db, type Params } from "../stats/db";
import { localIso } from "../stats/py";
import { GENERIC_INDEXES, GENERIC_SCHEMA, LOOKUP_INDEXES } from "../stats/schema";
import { localDay } from "../youtube/takeout";
import { splitTitles, UNKNOWN_SHOW, type View } from "./parser";
import { img, norm, queryKey, type TmdbEpisode, type TmdbLookup, type TmdbTitle } from "./tmdb";

export const SEARCH_URL = "https://www.netflix.com/search?q=";

export interface NetflixBuildOptions {
  timeZone: string;
  builtAt?: string;
  /** Estimated lengths when Netflix gives none (quick download) and TMDB has no runtime (config.toml [netflix]). */
  fallbackEpisodeMin?: number;
  fallbackMovieMin?: number;
  sessionGapS?: number;
  searchUrl?: string;
}

export type TmdbCatalog = Pick<TmdbLookup, "titles" | "resolutions" | "parents" | "episodes">;

const slugPart = (p: string | null) => (p ?? "").toLowerCase().replace(/[^0-9a-z]+/g, "-").replace(/^-+|-+$/g, "");
export const slug = (...parts: (string | null)[]) => parts.map(slugPart).join("|");

/** Python's urllib.parse.quote: UTF-8, keeping letters, digits, "_.-~" and "/". */
export function pyQuote(s: string): string {
  let out = "";
  for (const b of new TextEncoder().encode(s)) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9_.\-~/]/.test(c) ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** UTC seconds of a local wall-clock time (day at 00:00, plus `seconds`) in a time zone. */
export function localWallEpoch(day: string, seconds: number, timeZone: string): number {
  const guess = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), 0, 0, seconds) / 1000;
  const o1 = localDay(guess, timeZone).offsetMin;
  const epoch = guess - o1 * 60;
  const o2 = localDay(epoch, timeZone).offsetMin;
  return o2 === o1 ? epoch : guess - o2 * 60;
}

const EP_NUM = /^episode\s+(\d+)$/i;
const SEASON_NUM = /^season\s+(\d+)$/i;

interface Episode { season: number; number: number; name: string | null; runtime_min: number | null; still_path: string | null; air_date: string | null }

/** TMDB's episode for a Netflix (season, episode title): by name, else "Season N" + "Episode M" (tmdb.episode_lookup). */
export function episodeLookup(episodes: Record<string, TmdbEpisode[]>) {
  const all: (Episode & { show: number })[] = [];
  for (const [id, eps] of Object.entries(episodes)) {
    for (const [season, number, name, runtime_min, still_path, air_date] of eps) {
      if (season > 0) all.push({ show: Number(id), season, number, name, runtime_min, still_path, air_date });
    }
  }
  all.sort((a, b) => a.season - b.season || a.number - b.number);
  const byName = new Map<string, Episode>();
  const bySeasonName = new Map<string, Episode>();
  const byNum = new Map<string, Episode>();
  for (const e of all) {
    if (e.name) {
      const k = `${e.show}|${norm(e.name)}`;
      if (!byName.has(k)) byName.set(k, e);
      bySeasonName.set(`${e.show}|${e.season}|${norm(e.name)}`, e);
    }
    byNum.set(`${e.show}|${e.season}|${e.number}`, e);
  }
  return (showId: number, season: string | null, episode: string | null): Episode | null => {
    if (!episode) return null;
    const s = SEASON_NUM.exec((season ?? "").trim());
    if (s) {   // season known: look inside it first (shows reuse names like "Episode 1" every season)
      const n = parseInt(s[1]!, 10);
      let hit = bySeasonName.get(`${showId}|${n}|${norm(episode)}`);
      const e = EP_NUM.exec(episode.trim());
      if (!hit && e) hit = byNum.get(`${showId}|${n}|${parseInt(e[1]!, 10)}`);
      if (hit) return hit;
    }
    return byName.get(`${showId}|${norm(episode)}`) ?? null;
  };
}

/**
 * One viewing as the show build reads it: the title split into show / season / episode by the app's own rules
 * (Netflix and Prime Video write titles differently). `number` is an episode number known apart from its name.
 */
export type ShowView = Omit<View, "supplemental" | "attributes" | "source"> & { id: number; number?: number | null };

/** The viewings in a Netflix history file, with each title read back into show / season / episode. */
export function viewsOf(history: HistoryFile): ShowView[] {
  const titleOf = (id: string) => history.labels[id]?.title ?? id;
  const parts = splitTitles(history.plays.map((p) => titleOf(p.item_id)));
  let day: string | null = null;
  let pos = 0;
  return history.plays.map((p, i) => {
    const title = titleOf(p.item_id);
    const [rawShow, season, episode, kind] = parts.get(title)!;
    const show = rawShow !== null && !rawShow.trim() ? UNKNOWN_SHOW : rawShow;
    pos = p.day === day ? pos + 1 : 1;
    day = p.day;
    return { id: i + 1, title, show, season, episode, kind, local_date: p.day, started_at: p.started_at, tz_offset_min: p.tz_offset_min,
      duration_s: p.duration_s, order: pos };
  });
}

const WATCH_COLS = ["entry_id", "kind", "video_id", "channel_id", "start_epoch", "local_iso", "local_date", "year", "month", "local_hour",
  "local_minute", "local_dow", "duration_s", "est_s", "max_s", "est_method", "gap_next_s", "session_id", "bucket", "short_basis",
  "is_background", "is_live", "delayed_fix", "category_id", "published_epoch"];
const ITEM_COLS = ["item_id", "status", "title", "creator_id", "thumb_small", "thumb_large", "duration_s", "published_at", "category_id", "url", "extra"];
const CREATOR_COLS = ["creator_id", "status", "title", "handle", "avatar_url", "subscriber_count", "item_count", "country", "created_at", "url", "extra"];

export const CATALOG_EPISODES_SCHEMA = `
CREATE TABLE catalog_episodes (
    creator_id  TEXT NOT NULL,
    season      INTEGER NOT NULL,
    number      INTEGER NOT NULL,
    name        TEXT,
    runtime_min INTEGER,
    still       TEXT,
    air_date    TEXT,
    PRIMARY KEY (creator_id, season, number)
);`;

export function buildNetflix(SQL: SqlJsStatic, history: HistoryFile, tmdb: TmdbCatalog, opts: NetflixBuildOptions): Db {
  if (history.app !== "netflix") throw new Error("not a Netflix history file");
  return buildShows(SQL, viewsOf(history), tmdb, opts);
}

/**
 * The stats tables from viewings already split into shows and movies, oldest first (Netflix, and Prime Video
 * with its own search link), as the Python app's netflix ingest build().
 */
export function buildShows(SQL: SqlJsStatic, views: ShowView[], tmdb: TmdbCatalog, opts: NetflixBuildOptions): Db {
  const fallback = { episode: (opts.fallbackEpisodeMin ?? 42) * 60, movie: (opts.fallbackMovieMin ?? 110) * 60 };
  const gap = opts.sessionGapS ?? 1800;
  const searchUrl = opts.searchUrl ?? SEARCH_URL;
  const hasTimes = views.some((v) => v.started_at !== null);
  const info = (media: "tv" | "movie", name: string | null): TmdbTitle | null => (name ? tmdb.titles[queryKey(media, name)] ?? null : null);
  const findEpisode = episodeLookup(tmdb.episodes);

  const watches: Params[] = [];
  const items = new Map<string, Params>();
  const creators = new Map<string, Params>();
  const genres: Params[] = [];
  let session = 0;
  let prevEnd: number | null = null;
  let prevDate: string | null = null;
  for (const r of views) {
    let { kind, show, episode } = r;
    if (kind === "unknown") {   // one-off with a colon: TMDB settled it, else it counts as a movie
      const res = tmdb.resolutions[r.title];
      [kind, show, episode] = res ? [res.kind, res.show, res.episode] : ["movie", null, null];
    }
    if (kind !== "episode") show = episode = null;
    let season = r.season;
    const parent = show ? tmdb.parents[show] : undefined;
    if (parent) {   // "One Piece: East Blue" -> One Piece, season "East Blue"
      show = parent.parent;
      season = season || parent.season;
    }
    const t = show ? info("tv", show) : info("movie", r.title);
    let ep = t && show ? findEpisode(t.tmdb_id, season, episode) : null;
    if (t && show && !ep && r.number) ep = findEpisode(t.tmdb_id, season, `Episode ${r.number}`);
    const runtimeMin = (ep?.runtime_min || null) ?? (t ? t.runtime_min : null);
    const runtimeS = runtimeMin ? runtimeMin * 60 : null;
    const itemId = show ? `ep:${slug(show, season, episode)}` : `mv:${slug(r.title)}`;
    const creatorId = show ? `show:${slug(show)}` : null;

    let start: number;
    let offset: number;
    let est: number;
    let method: string;
    if (r.started_at !== null) {
      start = r.started_at;
      offset = r.tz_offset_min ?? localDay(start, opts.timeZone).offsetMin;
      [est, method] = [r.duration_s || 0, "exact"];
      if (prevEnd === null || start - prevEnd > gap) session += 1;
      prevEnd = start + est;
    } else {
      // quick download: dates only. Keep the file's order within a day; one session per day.
      start = localWallEpoch(r.local_date, r.order, opts.timeZone);
      offset = localDay(start, opts.timeZone).offsetMin;
      [est, method] = runtimeS ? [runtimeS, "runtime"] : [fallback[kind as "episode" | "movie"], "fallback"];
      if (r.local_date !== prevDate) session += 1;
      prevDate = r.local_date;
    }
    const iso = localIso(start, offset);
    const localDate = r.started_at === null ? r.local_date : iso.slice(0, 10);
    const hour = +iso.slice(11, 13);
    const minute = +iso.slice(14, 16);
    const dow = (new Date(`${localDate}T00:00:00Z`).getUTCDay() + 6) % 7;
    watches.push([r.id, kind, itemId, creatorId, start, iso, localDate, +localDate.slice(0, 4), localDate.slice(0, 7), hour, hour * 60 + minute,
      dow, r.duration_s, est, runtimeS || r.duration_s || null, method, null, session, "long", null, 0, 0, 0, null, null]);

    if (!items.has(itemId)) {
      items.set(itemId, [
        itemId, t ? "ok" : "unknown", show ? episode : (t ? t.name : r.title), creatorId,
        ep?.still_path ? img(ep.still_path, "w300") : (t ? img(t.poster_path, "w185") : null),
        t ? img((ep ? ep.still_path : null) || t.backdrop_path || t.poster_path, "w780") : null,
        runtimeS, t ? t.first_air_date : null, null, searchUrl + pyQuote(show ?? r.title),
        JSON.stringify({ show, season, episode, kind, netflix_title: r.title, year: t ? t.year : null,
          overview: t && !show ? t.overview : null, poster: t ? img(t.poster_path, "w500") : null, tmdb_id: t ? t.tmdb_id : null,
          tmdb_type: show ? "tv" : "movie", season_number: ep ? ep.season : null, episode_number: ep ? ep.number : null,
          air_date: ep ? ep.air_date : null }),
      ]);
      if (t) for (const g of t.genres) genres.push([itemId, g]);
    }
    if (creatorId && !creators.has(creatorId)) {
      creators.set(creatorId, [
        creatorId, t ? "ok" : "unknown", t ? t.name : show, null, t ? img(t.poster_path, "w185") : null, null, t ? t.episodes : null,
        t ? t.country : null, t ? t.first_air_date : null, searchUrl + pyQuote(show!),
        t ? JSON.stringify({ topics: t.genres, seasons: t.seasons, year: t.year, overview: t.overview, poster: img(t.poster_path, "w500"),
          backdrop: img(t.backdrop_path, "w1280"), tmdb_id: t.tmdb_id }) : null,
      ]);
    }
  }

  const db = new Db(new SQL.Database());
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;");
  db.exec(GENERIC_SCHEMA + CATALOG_EPISODES_SCHEMA);
  db.exec("BEGIN");
  db.insertRows("watches", WATCH_COLS, watches);
  db.insertRows("items", ITEM_COLS, [...items.values()]);
  db.insertRows("creators", CREATOR_COLS, [...creators.values()]);
  db.insertRows("item_genres", ["item_id", "genre"], genres);
  // every episode of each matched show, for show progress and the episode checklist
  const episodes = new Map<string, Params>();
  for (const [creatorId, row] of creators) {
    const extra = row[10] ? (JSON.parse(row[10] as string) as { tmdb_id: number }) : null;
    for (const [season, number, name, runtime, still, air] of (extra && tmdb.episodes[String(extra.tmdb_id)]) || []) {
      if (season > 0) episodes.set(`${creatorId}|${season}|${number}`, [creatorId, season, number, name, runtime, still ? img(still, "w300") : null, air]);
    }
  }
  db.insertRows("catalog_episodes", ["creator_id", "season", "number", "name", "runtime_min", "still", "air_date"], [...episodes.values()]);
  db.exec(GENERIC_INDEXES + LOOKUP_INDEXES);
  // what this data can show: real times of day only come with the full export
  db.setMeta("extra_capabilities", hasTimes ? "time_of_day" : "estimated_time");
  db.setMeta("built_at", opts.builtAt ?? new Date().toISOString());
  db.setMeta("timezone", opts.timeZone);
  db.exec("COMMIT");
  db.exec("ANALYZE");
  return db;
}

