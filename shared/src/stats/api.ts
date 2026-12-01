/**
 * The stats API, answered in the browser: the same paths, query parameters and JSON as the Python app's
 * /api routes (backend/ytw/api.py), computed from the in-memory database. Results are cached until the
 * database is rebuilt.
 */
import type { Db } from "./db";
import { ALL_BUCKETS, checkYear, dataBounds, Filters, type Range, resolveRange, StatsError } from "./common";
import * as ads from "./ads";
import * as details from "./details";
import * as evolution from "./evolution";
import * as overview from "./overview";
import * as patterns from "./patterns";
import * as records from "./records";
import * as games from "./games";
import * as music from "./music";
import * as shows from "./shows";
import * as tops from "./tops";
import { gamesWrapped, musicWrapped, netflixWrapped, type Personalities, wrapped } from "./wrapped";
import { WATCH_CONFIG } from "../youtube/watchtime";

export interface StatsContext {
  db: Db;
  /** The person's time zone (IANA name), for "today" and the meta answer. */
  timeZone: string;
  /** Today's date in that zone, YYYY-MM-DD. */
  today: string;
  /** The platform's descriptor as /api/meta returns it. */
  platform: Record<string, unknown> & { capabilities?: string[] };
  personalities?: Personalities;
}

export interface StatsResponse {
  status: number;
  body: unknown;
}

type Query = URLSearchParams;
type Handler = (ctx: StatsContext, q: Query, m: RegExpExecArray) => unknown;

const TOP_KINDS: Record<string, (db: Db, r: Range, f: Filters, n: number) => unknown> = {
  channels: tops.topChannels, videos: tops.topVideos, categories: tops.topCategories, genres: tops.topGenres,
  tags: tops.topTags, artists: tops.topArtists, songs: tops.topSongs, movies: shows.topMovies, albums: music.topAlbums,
};
const SHOW_KINDS: Record<string, (db: Db, r: Range, f: Filters, n: number) => unknown> = {
  progress: (db, r, f, n) => shows.progress(db, r, f, n),
  binges: (db, r, f, n) => shows.binges(db, r, f, Math.min(n, 50)),
  days: (db, r, f, n) => shows.episodeDays(db, r, f, Math.min(n, 20)),
  rewatches: (db, r, f, n) => shows.rewatches(db, r, f, n),
  split: (db, r, f) => shows.split(db, r, f),
  home: (db, r, f) => shows.home(db, r, f),
  anime: (db, r, f) => shows.anime(db, r, f),
  anime_page: (db, r, f) => shows.animePage(db, r, f),
};
/** Capabilities the build may record the data turned out to have (backend/ytw/connectors/base.py CAPABILITIES). */
const EXTRA_CAPABILITIES = new Set(["shorts", "music", "ads", "search", "estimated_time", "time_of_day", "background", "categories",
  "genres", "tags", "series", "anime", "achievements"]);
const PATTERN_KINDS: Record<string, (db: Db, r: Range, f: Filters) => unknown> = {
  clock: patterns.clock, heatmap: patterns.heatmap, calendar: patterns.calendar, monthly: patterns.monthly,
  weekday_weekend: patterns.weekdayWeekend,
};

function parse(ctx: StatsContext, q: Query): [Range, Filters] {
  const r = resolveRange(ctx.db, q.get("range") ?? "all", q.get("start"), q.get("end"), ctx.today);
  const buckets = (q.get("buckets") ?? ALL_BUCKETS.join(",")).split(",").filter(Boolean);
  return [r, new Filters({ buckets, exclude_bg_time: q.get("bg") !== "0", metric: q.get("metric") ?? "count" })];
}

function intParam(q: Query, name: string, dflt: number, lo: number, hi: number): number {
  const raw = q.get(name);
  if (raw === null) return dflt;
  if (!/^-?\d+$/.test(raw.trim()) || raw.length > 12) throw new StatsError(400, `${name} must be a whole number`);
  return Math.max(lo, Math.min(parseInt(raw.trim(), 10), hi));
}
const limit = (q: Query, dflt = 50) => intParam(q, "limit", dflt, 1, 1000);

function orNotFound<T>(v: T | null, what: string): T {
  if (v === null) throw new StatsError(404, `${what} not found`);
  return v;
}

const has = (ctx: StatsContext, cap: string) => (ctx.platform.capabilities ?? []).includes(cap);

function requireCap(ctx: StatsContext, cap: string): void {
  if (!(ctx.platform.capabilities ?? []).includes(cap)) throw new StatsError(404, `${String(ctx.platform.name)} has no ${cap} data`);
}

function requireFamily(ctx: StatsContext, family: string): void {
  if (ctx.platform.family !== family) throw new StatsError(404, `${String(ctx.platform.name)} isn't a ${family} platform`);
}

function yearParam(s: string): number {
  return checkYear(parseInt(s, 10));
}

const ROUTES: [RegExp, Handler][] = [
  [/^\/api\/meta$/, (ctx) => {
    const { db } = ctx;
    const bounds = dataBounds(db);
    const q = (sql: string) => Number(db.value(sql) ?? 0);
    return {
      timezone: ctx.timeZone,
      today: ctx.today,
      first_date: bounds?.[0] ?? null,
      last_date: bounds?.[1] ?? null,
      // games: the years with real activity (achievement unlocks too), not only tracked play
      years: [...new Set([...db.tuples("SELECT DISTINCT year FROM watches").map(([y]) => y as number),
        ...(db.getMeta("activity_years") ?? "").split(",").filter((y) => /^\d+$/.test(y)).map(Number)])].sort((a, b) => a - b),
      watches: q("SELECT COUNT(*) FROM watches"),
      platform: ctx.platform,
      enriched: q("SELECT COUNT(*) FROM items WHERE status='ok'") > 0,
      has_music: q("SELECT COUNT(*) FROM watches WHERE bucket='music'") > 0,
      by_bucket: Object.fromEntries(db.tuples("SELECT bucket, COUNT(*) FROM watches GROUP BY bucket")),
      has_search: false,
      built_at: db.getMeta("built_at"),
      tracked_since: db.getMeta("tracked_since"),
      watchtime: {
        session_gap_minutes: WATCH_CONFIG.session_gap_s / 60,
        max_seconds_per_video: WATCH_CONFIG.max_per_video_s,
        unknown_duration_fallback_seconds: WATCH_CONFIG.fallback_s,
        max_possible_cap_seconds: WATCH_CONFIG.max_possible_cap_s,
      },
    };
  }],
  [/^\/api\/overview$/, (ctx, q) => { const [r, f] = parse(ctx, q); return overview.overview(ctx.db, r, f); }],
  [/^\/api\/recent$/, (ctx, q) => {
    const [, f] = parse(ctx, q);
    return overview.recent(ctx.db, f, limit(q, 20), intParam(q, "offset", 0, 0, 10_000_000));
  }],
  [/^\/api\/top\/([^/]+)$/, (ctx, q, m) => {
    const fn = TOP_KINDS[m[1]!];
    if (!fn) throw new StatsError(404, `unknown list: ${m[1]}`);
    const [r, f] = parse(ctx, q);
    return { range: r.toDict(), metric: f.metric, items: fn(ctx.db, r, f, limit(q)) };
  }],
  [/^\/api\/patterns\/([^/]+)$/, (ctx, q, m) => {
    const fn = PATTERN_KINDS[m[1]!];
    if (!fn) throw new StatsError(404, `unknown pattern: ${m[1]}`);
    const [r, f] = parse(ctx, q);
    return { range: r.toDict(), data: fn(ctx.db, r, f) };
  }],
  [/^\/api\/records$/, (ctx, q) => { const [r, f] = parse(ctx, q); return { range: r.toDict(), ...records.records(ctx.db, r, f, ctx.today) }; }],
  [/^\/api\/milestones$/, (ctx, q) => { const [, f] = parse(ctx, q); return records.milestones(ctx.db, f); }],
  [/^\/api\/evolution\/([^/]+)$/, (ctx, q, m) => {
    const [r, f] = parse(ctx, q);
    const db = ctx.db;
    const fns: Record<string, () => unknown> = {
      top_per_year: () => evolution.topChannelPerYear(db, f),
      bar_race: () => evolution.barRace(db, r, f, limit(q, 10)),
      discoveries: () => evolution.newDiscoveries(db, r, f, limit(q, 30)),
      loyalty: () => evolution.loyalty(db, f, 3, limit(q, 30)),
      fell_off: () => evolution.fellOff(db, f, ctx.today, null, 365, 30, limit(q, 30)),
      mix: () => evolution.mixByYear(db, f, q.get("by") ?? "category"),
    };
    const fn = fns[m[1]!];
    if (!fn) throw new StatsError(404, `unknown evolution view: ${m[1]}`);
    return fn();
  }],
  [/^\/api\/ads$/, (ctx, q) => {
    requireCap(ctx, "ads");
    const [r] = parse(ctx, q);
    return { range: r.toDict(), ...ads.ads(ctx.db, r) };
  }],
  [/^\/api\/shows\/([^/]+)$/, (ctx, q, m) => {
    requireCap(ctx, "series");
    const fn = SHOW_KINDS[m[1]!];
    if (!fn) throw new StatsError(404, `unknown show stat: ${m[1]}`);
    const [r, f] = parse(ctx, q);
    return { range: r.toDict(), data: fn(ctx.db, r, f, limit(q, m[1] === "binges" || m[1] === "days" ? 10 : 50)) };
  }],
  [/^\/api\/show\/([^/]+)$/, (ctx, q, m) => {
    requireCap(ctx, "series");
    const [, f] = parse(ctx, q);
    return orNotFound(shows.showDetail(ctx.db, decodeURIComponent(m[1]!), f, ctx.today), "show");
  }],
  [/^\/api\/channel\/([^/]+)$/, (ctx, q, m) => {
    const [r, f] = parse(ctx, q);
    return orNotFound(details.channel(ctx.db, decodeURIComponent(m[1]!), r, f), "channel");
  }],
  [/^\/api\/video\/([^/]+)$/, (ctx, _q, m) => orNotFound(details.video(ctx.db, decodeURIComponent(m[1]!)), "video")],
  [/^\/api\/album\/([^/]+)$/, (ctx, q, m) => {
    requireFamily(ctx, "music");
    const [r, f] = parse(ctx, q);
    return orNotFound(music.album(ctx.db, decodeURIComponent(m[1]!), r, f), "album");
  }],
  [/^\/api\/music\/records$/, (ctx, q) => {
    requireFamily(ctx, "music");
    const [r, f] = parse(ctx, q);
    return { range: r.toDict(), ...music.records(ctx.db, r, f) };
  }],
  [/^\/api\/games\/achievements$/, (ctx, q) => {
    requireFamily(ctx, "games");
    const [r] = parse(ctx, q);
    return { range: r.toDict(), ...games.achievementsSummary(ctx.db, r, ctx.timeZone) };
  }],
  [/^\/api\/games\/game\/([^/]+)$/, (ctx, _q, m) => {
    requireFamily(ctx, "games");
    return orNotFound(games.gameAchievements(ctx.db, decodeURIComponent(m[1]!), ctx.timeZone), "game");
  }],
  [/^\/api\/games\/activity$/, (ctx, q) => {
    requireFamily(ctx, "games");
    const [r] = parse(ctx, q);
    return { range: r.toDict(), ...games.activity(ctx.db, r, ctx.timeZone) };
  }],
  [/^\/api\/games\/timeline$/, (ctx) => { requireFamily(ctx, "games"); return games.timeline(ctx.db, ctx.timeZone); }],
  [/^\/api\/games\/years$/, (ctx) => { requireFamily(ctx, "games"); return games.years(ctx.db, ctx.timeZone); }],
  [/^\/api\/games\/records$/, (ctx, q) => {
    requireFamily(ctx, "games");
    const [r] = parse(ctx, q);
    return { range: r.toDict(), ...games.records(ctx.db, ctx.timeZone, r.label === "All time" ? null : r) };
  }],
  [/^\/api\/category\/([^/]+)$/, (ctx, q, m) => {
    const [r, f] = parse(ctx, q);
    return orNotFound(details.category(ctx.db, decodeURIComponent(m[1]!), r, f), "category");
  }],
  [/^\/api\/genre\/(.+)$/, (ctx, q, m) => {
    const [r, f] = parse(ctx, q);
    return orNotFound(details.genre(ctx.db, decodeURIComponent(m[1]!), r, f), "genre");
  }],
  [/^\/api\/year\/(-?\d+)$/, (ctx, q, m) => {
    const y = yearParam(m[1]!);
    const [, f] = parse(ctx, q);
    return details.year(ctx.db, y, f, ctx.today);
  }],
  [/^\/api\/wrapped\/(-?\d+)$/, (ctx, q, m) => {
    const y = yearParam(m[1]!);
    const [, f] = parse(ctx, q);
    const mode = q.get("mode") ?? "all";
    if (ctx.platform.family === "games") {
      if (!["all", "videos", "shorts"].includes(mode)) throw new StatsError(400, "mode must be one of all, videos, shorts");
      return { ...gamesWrapped(ctx.db, y, ctx.personalities ?? {}, ctx.timeZone), platform: String(ctx.platform.id) };
    }
    if (ctx.platform.family === "music") {
      if (!["all", "videos", "shorts"].includes(mode)) throw new StatsError(400, "mode must be one of all, videos, shorts");
      return { ...musicWrapped(ctx.db, y, f, ctx.personalities ?? {}, ctx.today), platform: String(ctx.platform.id) };
    }
    if (has(ctx, "series")) {
      if (!["all", "videos", "shorts"].includes(mode)) throw new StatsError(400, "mode must be one of all, videos, shorts");
      return { ...netflixWrapped(ctx.db, y, f, ctx.personalities ?? {}, ctx.today, has(ctx, "time_of_day"), has(ctx, "anime")),
        platform: String(ctx.platform.id) };
    }
    return wrapped(ctx.db, y, f, ctx.personalities ?? {}, ctx.today, mode);
  }],
];

/** A small LRU of answers, dropped whenever the database is rebuilt (built_at changes). */
export class StatsApi {
  /** One cache per database (each app has its own), so answers can never cross between apps. */
  private caches = new WeakMap<Db, { stamp: string | null; answers: Map<string, unknown> }>();

  constructor(private readonly size = 512) {}

  /** Answer one request, e.g. handle(ctx, "/api/top/channels?range=2024&metric=time"). */
  handle(ctx: StatsContext, url: string): StatsResponse {
    const u = new URL(url, "http://stats.local");
    const route = ROUTES.find(([re]) => re.test(u.pathname));
    if (!route) return { status: 404, body: { detail: "Not Found" } };
    const stamp = ctx.db.getMeta("built_at");
    let cache = this.caches.get(ctx.db);
    if (!cache || cache.stamp !== stamp) {
      cache = { stamp, answers: new Map() };
      this.caches.set(ctx.db, cache);
    }
    const answers = cache.answers;
    const sorted = [...u.searchParams.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    const key = `${ctx.today}|${String(ctx.platform.id)}|${(ctx.platform.capabilities ?? []).join(",")}|${u.pathname}?${new URLSearchParams(sorted).toString()}`;
    if (answers.has(key)) {
      const body = answers.get(key);
      answers.delete(key);
      answers.set(key, body);
      return { status: 200, body };
    }
    try {
      // what this data can show (e.g. real times of day) is recorded with it by the build
      const extra = (ctx.db.getMeta("extra_capabilities") ?? "").split(",").filter((c) => EXTRA_CAPABILITIES.has(c));
      const caps = [...new Set([...(ctx.platform.capabilities ?? []), ...extra])].sort();
      const body = route[1]({ ...ctx, platform: { ...ctx.platform, capabilities: caps } }, u.searchParams, route[0].exec(u.pathname)!);
      answers.set(key, body);
      if (answers.size > this.size) answers.delete(answers.keys().next().value!);
      return { status: 200, body };
    } catch (e) {
      if (e instanceof StatsError) return { status: e.status, body: { detail: e.message } };
      throw e;
    }
  }
}
