/** Everything the YouTube Wrapped story needs for one year, plus the viewer personality (port of wrapped.py). */
import { type Db, num } from "./db";
import { Filters, Range, StatsError, timeExpr, where } from "./common";
import * as evolution from "./evolution";
import * as games from "./games";
import * as music from "./music";
import * as overview from "./overview";
import * as patterns from "./patterns";
import * as records from "./records";
import * as shows from "./shows";
import * as tops from "./tops";
import { fixed, pyRound, ymd } from "./py";

export const METRICS = ["night_share", "early_share", "weekend_share", "shorts_share", "music_share", "gaming_share",
  "background_share", "top5_share", "explorer_ratio", "avg_session_min"] as const;

export interface Personality {
  id: string;
  name: string;
  metric: string;
  threshold: number;
  emoji?: string;
  color?: string;
  tagline?: string;
  reason?: string;
}
export interface Personalities {
  personality?: Personality[];
  fallback?: Partial<Personality>;
}

/** Check a parsed personalities.toml the way load_personalities does. */
export function checkPersonalities(cfg: Personalities, metrics: readonly string[] = METRICS): Personalities {
  for (const p of cfg.personality ?? []) {
    if (!metrics.includes(p.metric)) throw new Error(`personality ${p.id}: unknown metric '${p.metric}'`);
    if (!p.threshold) throw new Error(`personality ${p.id}: threshold must be > 0`);
  }
  return cfg;
}

export const MODES: Record<string, readonly string[]> = {
  all: ["long", "short", "music", "unknown"], videos: ["long", "music"], shorts: ["short"],
};

export function personalityMetrics(db: Db, r: Range, f: Filters): Record<string, number> {
  const [wSql, p] = where(r, f);
  const row = db.one(`
    SELECT COUNT(*),
           SUM(w.local_hour < 5), SUM(w.local_hour BETWEEN 5 AND 8), SUM(w.local_dow >= 5),
           SUM(w.bucket = 'short'), SUM(w.bucket = 'music'), SUM(w.category_id = '20'),
           SUM(w.est_s), SUM(CASE WHEN w.is_background = 1 THEN w.est_s ELSE 0 END),
           COUNT(DISTINCT w.channel_id), SUM(w.channel_id IS NOT NULL)
    FROM watches w WHERE ${wSql}`, p)!.map(num);
  const [n, night, early, weekend, shorts, music, gaming, estAll, bgS, chans, withChan] = row as number[];
  if (!n) return Object.fromEntries(METRICS.map((m) => [m, 0]));
  const top5 = num(db.value(`SELECT COALESCE(SUM(c), 0) FROM (SELECT COUNT(*) c FROM watches w
    WHERE ${wSql} AND w.channel_id IS NOT NULL GROUP BY w.channel_id ORDER BY c DESC LIMIT 5)`, p));
  const sess = num(db.value(`SELECT AVG(t) FROM (SELECT SUM(${timeExpr(f)}) t FROM watches w
    WHERE ${wSql} GROUP BY w.session_id)`, p));
  return {
    night_share: night! / n, early_share: early! / n, weekend_share: weekend! / n, shorts_share: shorts! / n,
    music_share: music! / n, gaming_share: gaming! / n,
    background_share: estAll ? bgS! / estAll : 0,
    top5_share: withChan ? top5 / withChan : 0,
    explorer_ratio: withChan ? chans! / withChan : 0,
    avg_session_min: sess / 60,
  };
}

const pub = (p: Partial<Personality>) => ({ id: p.id ?? null, name: p.name ?? null, emoji: p.emoji ?? null, color: p.color ?? null,
  tagline: p.tagline ?? null });

/** Highest value/threshold wins if it reaches 1; otherwise the fallback. */
export function pickPersonality(metrics: Record<string, number>, cfg: Personalities, skip: ReadonlySet<string> = new Set()) {
  const scored = (cfg.personality ?? []).filter((p) => !skip.has(p.metric))
    .map((p) => { const value = metrics[p.metric] ?? 0; return { s: value / p.threshold, value, p }; });
  scored.sort((a, b) => b.s - a.s);
  const also = scored.slice(1, 4).filter((x) => x.s >= 1)
    .map(({ s, p }) => ({ id: p.id, name: p.name, emoji: p.emoji ?? "", score: pyRound(s, 2) }));
  if (scored.length && scored[0]!.s >= 1) {
    const { s, value, p } = scored[0]!;
    const fill: Record<string, string> = { pct: `${fixed(value * 100, 0)}%`, value: fixed(value, 0), value1: fixed(value, 1),
      inverse: value ? fixed(1 / value, 0) : "∞" };
    const reason = (p.reason ?? "").replace(/\{(\w+)\}/g, (m, k: string) => fill[k] ?? m);
    return { ...pub(p), reason, metric: p.metric, value, score: pyRound(s, 2), also };
  }
  const fb = cfg.fallback ?? { id: "all_rounder", name: "The All-Rounder", emoji: "⭐" };
  return { ...pub(fb), reason: fb.reason ?? "", metric: null, value: null, score: null, also: [] };
}

/** mode: all | videos (long-form + music) | shorts. */
export function wrapped(db: Db, year: number, f: Filters, personalities: Personalities, today: string, mode = "all") {
  const buckets = MODES[mode];
  if (!buckets) throw new StatsError(400, `mode must be one of ${Object.keys(MODES).join(", ")}`);
  const r = new Range(ymd(year, 1, 1), ymd(year, 12, 31), String(year));
  const base = f.with({ buckets });
  const ov = overview.overview(db, r, base);
  if (!ov.videos) return { year, mode, empty: true };
  const rankF = mode === "all" ? f.with({ buckets: MODES.videos }) : base;
  const byTime = rankF.with({ metric: "time" });
  const shortsF = new Filters({ buckets: MODES.shorts, exclude_bg_time: f.exclude_bg_time, metric: "count" });
  const rec = records.records(db, r, base, today);
  const clock = patterns.clock(db, r, base);
  const metrics = personalityMetrics(db, r, base);
  const topByTime = tops.topChannels(db, r, byTime, 1);
  const discoveries = evolution.newDiscoveries(db, r, base, 3);
  let peak = clock[0]!;
  for (const h of clock) if (h.count > peak.count) peak = h;
  return {
    year, mode, empty: false,
    overview: { videos: ov.videos, unique_videos: ov.unique_videos, unique_channels: ov.unique_channels, est_s: ov.est_s,
      max_s: ov.max_s, active_days: ov.active_days, days: ov.days, pct_days_active: ov.pct_days_active, split: ov.split,
      change: ov.change },
    top_channels: tops.topChannels(db, r, rankF, 5),
    top_channel_by_time: topByTime[0] ?? null,
    top_shorts_channels: mode === "all" ? tops.topChannels(db, r, shortsF, 5) : [],
    top_videos: tops.topVideos(db, r, rankF, 5),
    top_categories: tops.topCategories(db, r, base, 3),
    top_genres: tops.topGenres(db, r, base, 3),
    clock,
    peak_hour: peak.hour,
    biggest_day: rec.biggest_day.by_count,
    longest_session: rec.longest_session,
    streak: rec.streaks.longest,
    latest_night: rec.latest_night,
    discovery: discoveries[0] ?? null,
    metrics,
    personality: pickPersonality(metrics, personalities, mode === "all" ? new Set() : new Set(["shorts_share"])),
  };
}

// ------------------------------------------------------------------ shows (Netflix; Crunchyroll with `anime`)

export const NETFLIX_METRICS = ["binge_day_share", "finish_rate", "drop_rate", "top_show_share", "anime_share", "movie_share",
  "weekend_share", "night_share", "shows_count", "episodes_per_day",
  // anime (Crunchyroll): audio language, simulcast, and what kind of anime (AniList tags / genres)
  "dub_share", "sub_share", "simulcast_share", "shounen_share", "isekai_share", "romance_share", "slice_of_life_share", "sports_share",
  "psychological_share"] as const;
/** Metrics that need real start times (the quick download puts every view at midnight). */
export const TIME_METRICS: ReadonlySet<string> = new Set(["night_share", "early_share"]);

/** Shares of episodes: dubbed / subbed, watched within a week of airing, and by kind of anime. Zero where unknown. */
export function animeMetrics(db: Db, r: Range, f: Filters, n: number): Record<string, number> {
  const [wSql, p] = where(r, f);
  const rows = db.tuples(`SELECT json_extract(i.extra, '$.dubbed'), w.start_epoch, w.published_epoch, c.extra,
               (SELECT group_concat(g.genre, '|') FROM item_genres g WHERE g.item_id = w.video_id)
        FROM watches w LEFT JOIN items i ON i.item_id = w.video_id
        LEFT JOIN creators c ON c.creator_id = w.channel_id WHERE ${wSql}`, p);
  const knownAudio = rows.map((x) => x[0]).filter((d) => d !== null && d !== undefined);
  const kinds: Record<string, string[]> = { shounen_share: ["shounen"], isekai_share: ["isekai"], romance_share: ["romance"],
    slice_of_life_share: ["slice of life", "iyashikei"], sports_share: ["sports"], psychological_share: ["psychological"] };
  const counts: Record<string, number> = Object.fromEntries(Object.keys(kinds).map((k) => [k, 0]));
  let simul = 0;
  for (const [, start, aired, extra, genres] of rows) {
    const lag = (start as number) - (aired as number);
    if (start && aired && lag >= 0 && lag <= 7 * 86400) simul += 1;
    const e = JSON.parse((extra as string | null) || "{}") as { tags?: string[]; topics?: string[] };
    const words = new Set([...(e.tags ?? []), ...(e.topics ?? [])].map((t) => t.toLowerCase()));
    for (const g of String(genres ?? "").split("|")) if (g) words.add(g.toLowerCase());
    for (const [k, names] of Object.entries(kinds)) counts[k] = counts[k]! + (names.some((w) => words.has(w)) ? 1 : 0);
  }
  return {
    dub_share: knownAudio.length ? knownAudio.filter(Boolean).length / knownAudio.length : 0,
    sub_share: knownAudio.length ? knownAudio.filter((d) => !d).length / knownAudio.length : 0,
    simulcast_share: n ? simul / n : 0,
    ...Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, n ? v / n : 0])),
  };
}

export function netflixMetrics(db: Db, r: Range, f: Filters, prog: { summary: Record<string, number> }): Record<string, number> {
  const [wSql, p] = where(r, f);
  const [n, episodes, movies, weekend, night, days] = db.one(`SELECT COUNT(*), SUM(w.kind = 'episode'), SUM(w.kind = 'movie'), SUM(w.local_dow >= 5), `
    + `SUM(w.local_hour < 5), COUNT(DISTINCT w.local_date) FROM watches w WHERE ${wSql}`, p)!.map(num) as [number, number, number, number, number, number];
  if (!n) return Object.fromEntries(NETFLIX_METRICS.map((m) => [m, 0]));
  const unknown = shows.UNKNOWN;
  const bingeDays = num(db.value(`SELECT COUNT(DISTINCT d) FROM (SELECT w.local_date d FROM watches w
    WHERE ${wSql} AND w.kind = 'episode' AND w.channel_id != '${unknown}'
    GROUP BY w.local_date, w.channel_id HAVING COUNT(*) >= 5)`, p));
  const topShow = num(db.value(`SELECT COALESCE(MAX(c), 0) FROM (SELECT COUNT(*) c FROM watches w
    WHERE ${wSql} AND w.kind = 'episode' AND w.channel_id != '${unknown}' GROUP BY w.channel_id)`, p));
  const namedEps = num(db.value(`SELECT COUNT(*) FROM watches w WHERE ${wSql} AND w.kind = 'episode' AND w.channel_id != '${unknown}'`, p));
  const animeViews = num(db.value(`SELECT COUNT(*) FROM watches w JOIN creators c ON c.creator_id = w.channel_id
    WHERE ${wSql} AND c.country = 'JP' AND EXISTS (SELECT 1 FROM item_genres g WHERE g.item_id = w.video_id AND g.genre = 'Animation')`, p));
  const s = prog.summary;
  const started = (s.finished ?? 0) + (s.watching ?? 0) + (s.dropped ?? 0);
  return {
    binge_day_share: days ? bingeDays / days : 0,
    finish_rate: started ? (s.finished ?? 0) / started : 0,
    drop_rate: started ? (s.dropped ?? 0) / started : 0,
    top_show_share: namedEps ? topShow / namedEps : 0,
    anime_share: animeViews / n,
    movie_share: movies / n,
    weekend_share: weekend / n,
    night_share: night / n,
    shows_count: started,
    episodes_per_day: days ? episodes / days : 0,
    ...animeMetrics(db, r, f, n),
  };
}

function animeCard(db: Db, r: Range, f: Filters) {
  const a = shows.animePage(db, r, f);
  const studio = a.studios[0];
  const season = a.seasons[0];
  return {
    sub: a.sub_dub.sub, dub: a.sub_dub.dub, simulcast: a.simulcast.episodes,
    simulcast_series: a.simulcast.series.slice(0, 3).map((x) => ({ key: x.key, title: x.title, poster: x.poster })),
    studio: studio ? { name: studio.name, count: studio.count, series: studio.series.slice(0, 4) } : null,
    season: season ? { season: season.season, series: season.series.slice(0, 4) } : null,
    score: a.scores.average,
  };
}

/** The shows Wrapped story (Netflix; Crunchyroll with `withAnime`): shows instead of channels, posters instead of avatars. */
export function netflixWrapped(db: Db, year: number, f: Filters, personalities: Personalities, today: string, hasTimes: boolean, withAnime: boolean) {
  const r = new Range(ymd(year, 1, 1), ymd(year, 12, 31), String(year));
  const base = new Filters({ exclude_bg_time: f.exclude_bg_time, metric: f.metric });
  const ov = overview.overview(db, r, base);
  if (!ov.videos) return { platform: "netflix", year, mode: "all", empty: true };
  const byTime = new Filters({ exclude_bg_time: f.exclude_bg_time, metric: "time" });
  const rec = records.records(db, r, base, today);
  const prog = shows.progress(db, r, base, 500);
  const finished = prog.shows.filter((x) => x.status === "finished");
  const topTime = tops.topChannels(db, r, byTime, 1);
  const discoveries = evolution.newDiscoveries(db, r, base, 4).filter((d) => d.channel_id !== shows.UNKNOWN);
  const clock = hasTimes ? patterns.clock(db, r, base) : [];
  const metrics = netflixMetrics(db, r, base, prog);
  let peak: number | null = null;
  if (clock.length) {
    let best = clock[0]!;
    for (const h of clock) if (h.count > best.count) best = h;
    peak = best.hour;
  }
  return {
    platform: "netflix", year, mode: "all", empty: false, has_times: hasTimes,
    overview: { videos: ov.videos, unique_videos: ov.unique_videos, unique_channels: ov.unique_channels, est_s: ov.est_s, max_s: ov.max_s,
      active_days: ov.active_days, days: ov.days, pct_days_active: ov.pct_days_active, split: ov.split, change: ov.change },
    top_channels: tops.topChannels(db, r, base, 5),
    top_channel_by_time: topTime[0] ?? null,
    top_movies: shows.topMovies(db, r, base, 5),
    top_genres: tops.topGenres(db, r, base, 5),
    kind_split: shows.split(db, r, base),
    progress: { summary: prog.summary, finished: finished.slice(0, 8), shows: prog.shows.length },
    binge: shows.binges(db, r, base, 1)[0] ?? null,
    episode_day: shows.episodeDays(db, r, base, 1)[0] ?? null,
    biggest_day: rec.biggest_day.by_count,
    streak: rec.streaks.longest,
    discovery: discoveries[0] ?? null,
    clock,
    peak_hour: peak,
    metrics,
    personality: pickPersonality(metrics, personalities, hasTimes ? new Set() : TIME_METRICS),
    anime: withAnime ? animeCard(db, r, base) : null,
  };
}

// ------------------------------------------------------------------ music (Spotify)

export const MUSIC_METRICS = ["night_share", "early_share", "weekend_share", "top_artist_share", "top5_share", "explorer_ratio",
  "repeat_share", "new_artist_share", "avg_session_min", "minutes_per_day"] as const;

/** Listening habits for the music personalities (all for the year; shares are 0..1). */
export function musicMetrics(db: Db, r: Range, f: Filters): Record<string, number> {
  const [wSql, p] = where(r, f);
  const [n, night, early, weekend, est, chans, days] = db.one(`
    SELECT COUNT(*), SUM(w.local_hour < 5), SUM(w.local_hour BETWEEN 5 AND 8), SUM(w.local_dow >= 5), SUM(w.est_s),
           COUNT(DISTINCT w.channel_id), COUNT(DISTINCT w.local_date) FROM watches w WHERE ${wSql}`, p)!.map((x) => num(x ?? 0)) as number[];
  if (!n) return Object.fromEntries(MUSIC_METRICS.map((m) => [m, 0]));
  const perArtist = db.tuples(`SELECT COUNT(*) c FROM watches w WHERE ${wSql} GROUP BY w.channel_id ORDER BY c DESC, w.channel_id LIMIT 5`, p)
    .map(([c]) => num(c));
  // the same song 3+ times in a day: the repeat button
  const repeats = num(db.value(`SELECT COALESCE(SUM(c), 0) FROM (SELECT COUNT(*) c FROM watches w WHERE ${wSql}
    GROUP BY w.local_date, w.video_id HAVING c >= 3)`, p));
  // streams of artists you first heard this year
  const fresh = num(db.value(`SELECT COUNT(*) FROM watches w WHERE ${wSql} AND w.channel_id IN (
    SELECT channel_id FROM watches GROUP BY channel_id HAVING MIN(local_date) >= ?)`, [...p, r.start]));
  const sess = num(db.value(`SELECT AVG(t) FROM (SELECT SUM(${timeExpr(f)}) t FROM watches w WHERE ${wSql} GROUP BY w.session_id)`, p) ?? 0);
  return {
    night_share: night! / n, early_share: early! / n, weekend_share: weekend! / n,
    top_artist_share: perArtist.length ? perArtist[0]! / n : 0,
    top5_share: perArtist.reduce((s, c) => s + c, 0) / n,
    explorer_ratio: chans! / n,
    repeat_share: repeats / n,
    new_artist_share: fresh / n,
    avg_session_min: sess / 60,
    minutes_per_day: days ? est! / 60 / days : 0,
  };
}

/** The music Wrapped story: minutes, top artists / songs / album, genres, clock, on repeat, a new artist. */
export function musicWrapped(db: Db, year: number, f: Filters, personalities: Personalities, today: string) {
  const r = new Range(ymd(year, 1, 1), ymd(year, 12, 31), String(year));
  const base = new Filters({ exclude_bg_time: f.exclude_bg_time, metric: "count" });
  const byTime = new Filters({ exclude_bg_time: f.exclude_bg_time, metric: "time" });
  const ov = overview.overview(db, r, base);
  if (!ov.videos) return { platform: "music", kind: "music", year, mode: "all", empty: true };
  const rec = records.records(db, r, base, today);
  const clock = patterns.clock(db, r, base);
  const discoveries = evolution.newDiscoveries(db, r, byTime, 1);
  const metrics = musicMetrics(db, r, base);
  let peak = clock[0]!;
  for (const h of clock) if (h.count > peak.count) peak = h;
  const first = num(db.value("SELECT MIN(year) FROM watches") ?? 0);
  return {
    kind: "music", year, mode: "all", empty: false,
    overview: { videos: ov.videos, unique_videos: ov.unique_videos, unique_channels: ov.unique_channels, est_s: ov.est_s,
      active_days: ov.active_days, days: ov.days, change: ov.change },
    top_artists: tops.topChannels(db, r, byTime, 5),
    top_tracks: tops.topVideos(db, r, base, 5),
    top_albums: music.topAlbums(db, r, byTime, 3),
    top_genres: tops.topGenres(db, r, byTime, 5),
    clock,
    peak_hour: peak.hour,
    biggest_day: rec.biggest_day.by_count,
    streak: rec.streaks.longest,
    on_repeat: music.records(db, r, base).on_repeat,
    discovery: discoveries[0] ?? null,
    metrics,
    // in the first year of data every artist is new: that personality would always win
    personality: pickPersonality(metrics, personalities, year <= first ? new Set(["new_artist_share"]) : new Set()),
  };
}

// ------------------------------------------------------------------ games (Steam, Epic, PlayStation)

export const GAMES_METRICS = ["top_game_share", "games_count", "new_game_share", "achievements", "rare_achievements",
  "weekend_share", "night_share", "active_days"] as const;

/** Playing habits for the games personalities, from the year's achievement unlocks. Shares are 0..1. */
export function gamesMetrics(y: ReturnType<typeof games.wrappedYear>): Record<string, number> {
  const n = y.unlocks;
  if (!n) return Object.fromEntries(GAMES_METRICS.map((m) => [m, 0]));
  const counts = Object.values(y.counts);
  return {
    top_game_share: Math.max(...counts) / n, games_count: counts.length,
    new_game_share: y.new.reduce((s, k) => s + (y.counts[k] ?? 0), 0) / n, achievements: n,
    rare_achievements: y.rarities.filter((p) => p !== null && p < 10).length,
    weekend_share: y.unlock_times.filter((t) => t.dow >= 5).length / n, night_share: y.unlock_times.filter((t) => t.hour < 5).length / n,
    active_days: y.active_days,
  };
}

/** The games Wrapped story, all of it real: the year's unlocks and, for days the server tracked, hours played. */
export function gamesWrapped(db: Db, year: number, personalities: Personalities, tz: string) {
  const r = new Range(ymd(year, 1, 1), ymd(year, 12, 31), String(year));
  const y = games.wrappedYear(db, r, tz);
  if (!y.unlocks && !y.tracked) return { kind: "games", year, mode: "all", empty: true };
  const metrics = gamesMetrics(y);
  const years = (db.getMeta("activity_years") ?? "").split(",").filter((v) => /^\d+$/.test(v)).map(Number);
  const first = years.length ? Math.min(...years) : year;
  const { counts: _c, new: _n, unlock_times: _t, rarities: _r, ...story } = y;
  return {
    kind: "games", year, mode: "all", empty: false,
    tracked_since: db.getMeta("tracked_since"),
    ...story,
    metrics,
    personality: pickPersonality(metrics, personalities, year <= first ? new Set(["new_game_share"]) : new Set()),
  };
}
