/**
 * Stats for platforms with episodic shows (Netflix; later Prime Video and Crunchyroll): show progress, binges,
 * rewatches, episodes vs movies, the home rows, one show's page, anime. Port of the Python app's stats/shows.py.
 *
 * Episodes are matched to each show's full episode list (catalog_episodes) through the season/episode numbers kept
 * in items.extra. Without those, progress falls back to the show's episode count and season binges can't be worked out.
 */
import { type Db, num, type Row, type Value } from "./db";
import { dataBounds, type Filters, Range, ranked, timeExpr, where } from "./common";
import * as evolution from "./evolution";
import { addDays, cmpStr, daysBetween, pyRound } from "./py";
import * as tops from "./tops";
import { attach, VIDEO_INFO } from "./tops";

export const UNKNOWN = "show:unknown-show";   // episodes Netflix listed without a show name
const WATCHING_DAYS = 30;       // a show watched within this many days of the period's end is "watching", not "dropped"
const MIN_BINGE_EPISODES = 3;   // shorter seasons don't count as binges
const REWATCH_GAP_DAYS = 7;     // two viewings this far apart are a rewatch (not finishing an episode the next day)
const BINGE_MAX_DAYS = 30;      // a show page's "seasons binged" only counts seasons finished within this many days
export const SIMULCAST_DAYS = 7;

/** Season / episode numbers as ints; null for missing or non-numeric ones ("", "SP", 12.5). */
export function asInt(v: Value | undefined | boolean): number | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const f = Number(v);
  return Number.isInteger(f) ? f : null;
}

const ph = (n: number) => Array(n).fill("?").join(",");
const parse = (s: Value | undefined): Record<string, any> => JSON.parse((s as string | null) || "{}") as Record<string, any>;

function asof(db: Db, r: Range): string {
  const bounds = dataBounds(db);
  return bounds && bounds[1] < r.end ? bounds[1] : r.end;
}

/** Episodes per show that had aired by `asofDay` (season 0 / specials left out), from the catalog. */
function aired(db: Db, keys: string[], asofDay: string): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  if (!keys.length || !db.hasTable("catalog_episodes")) return out;
  for (const [key, s, n] of db.tuples(`SELECT creator_id, season, number FROM catalog_episodes WHERE creator_id IN (${ph(keys.length)}) AND season > 0 `
    + "AND (air_date IS NULL OR air_date = '' OR substr(air_date, 1, 10) <= ?) ORDER BY season, number", [...keys, asofDay])) {
    if (!out.has(key as string)) out.set(key as string, []);
    out.get(key as string)!.push([s as number, n as number]);
  }
  return out;
}

const epKey = (s: number, n: number) => `${s},${n}`;

/** Per show: each episode's first watch day up to `until`, by (season, number) when matched, and the distinct episodes overall. */
function firstWatches(db: Db, keys: string[], until: string): Map<string, { eps: Map<string, string>; distinct: number }> {
  const out = new Map(keys.map((k) => [k, { eps: new Map<string, string>(), distinct: 0 }]));
  if (!keys.length) return out;
  for (const [key, , s, n, first] of db.tuples(`SELECT w.channel_id, w.video_id, json_extract(i.extra, '$.season_number'), `
    + `json_extract(i.extra, '$.episode_number'), MIN(w.local_date) FROM watches w LEFT JOIN items i ON i.item_id = w.video_id `
    + `WHERE w.channel_id IN (${ph(keys.length)}) AND w.kind = 'episode' AND w.local_date <= ? GROUP BY w.channel_id, w.video_id`, [...keys, until])) {
    const o = out.get(key as string)!;
    o.distinct += 1;
    const [si, ni] = [asInt(s), asInt(n)];
    if (si !== null && ni !== null) o.eps.set(epKey(si, ni), first as string);
  }
  return out;
}

function showInfo(db: Db, keys: string[]): Map<string, Row> {
  if (!keys.length) return new Map();
  return new Map(db.rows(`SELECT creator_id, title, avatar_url, item_count FROM creators WHERE creator_id IN (${ph(keys.length)})`, keys)
    .map((r) => [r.creator_id as string, r]));
}

export interface ShowProgress {
  key: string; title: Value; avatar_url: Value; count: number; time_s: number; last_watched: string; watched: number;
  total: number | null; pct: number | null; seasons_total: number | null; seasons_finished: number | null; status: "finished" | "watching" | "dropped";
}

/** How far you got into each show you watched in the period, and whether you finished, are still watching, or dropped it. */
export function progress(db: Db, r: Range, f: Filters, limit = 50) {
  const [wSql, p] = where(r, f);
  const rows = db.rows<{ k: string; cnt: number; time_s: number | null; last: string }>(
    `SELECT w.channel_id AS k, COUNT(*) AS cnt, SUM(${timeExpr(f)}) AS time_s, MAX(w.local_date) AS last `
    + `FROM watches w WHERE ${wSql} AND w.kind = 'episode' AND w.channel_id IS NOT NULL `
    + `AND w.channel_id != '${UNKNOWN}' GROUP BY w.channel_id ORDER BY ${f.metric === "time" ? "time_s" : "cnt"} DESC, k`, p);
  const asofDay = asof(db, r);
  const keys = rows.map((x) => x.k);
  const info = showInfo(db, keys);
  const airedEps = aired(db, keys, asofDay);
  const seen = firstWatches(db, keys, r.end);
  const shows: ShowProgress[] = [];
  const summary = { finished: 0, watching: 0, dropped: 0 };
  for (const row of rows) {
    const k = row.k;
    const meta = info.get(k);
    const eps = airedEps.get(k);
    const watchedEps = seen.get(k)!.eps;
    let watched: number;
    let total: number | null;
    let finale: boolean;
    let seasonsTotal: number | null = null;
    let seasonsDone: number | null = null;
    if (eps?.length) {
      const inAired = eps.filter(([s, n]) => watchedEps.has(epKey(s, n))).length;
      watched = Math.min(eps.length, Math.max(inAired, seen.get(k)!.distinct));
      total = eps.length;
      const last = eps[eps.length - 1]!;
      finale = watchedEps.has(epKey(last[0], last[1]));
      const perSeason = new Map<number, [number, number]>();
      for (const [s, n] of eps) {
        const x = perSeason.get(s) ?? [0, 0];
        x[1] += 1;
        x[0] += watchedEps.has(epKey(s, n)) ? 1 : 0;
        perSeason.set(s, x);
      }
      seasonsTotal = perSeason.size;
      seasonsDone = [...perSeason.values()].filter(([w, t]) => w === t).length;
    } else {
      watched = seen.get(k)!.distinct;
      total = meta && meta.item_count ? (meta.item_count as number) : null;
      finale = Boolean(total && watched >= total);
    }
    let status: ShowProgress["status"];
    if (total && ((finale && watched >= total * 0.8) || watched >= total)) status = "finished";
    else if (row.last >= addDays(asofDay, -WATCHING_DAYS)) status = "watching";
    else status = "dropped";
    summary[status] += 1;
    shows.push({
      key: k, title: meta ? meta.title! : k, avatar_url: meta ? meta.avatar_url! : null, count: row.cnt, time_s: row.time_s ?? 0,
      last_watched: row.last, watched, total, pct: total ? Math.min(1, watched / total) : null,
      seasons_total: seasonsTotal, seasons_finished: seasonsDone, status,
    });
  }
  return { summary, shows: shows.slice(0, limit) };
}

export interface Binge { key: string; title: Value; avatar_url: Value; season: number; episodes: number; days: number; start: string; end: string; per_day: number }

/** Seasons you finished, fastest first (finished = every aired episode watched, the last one in the period). */
export function binges(db: Db, r: Range, f: Filters, limit = 10): Binge[] {
  const [wSql, p] = where(r, f);
  const keys = db.tuples(`SELECT DISTINCT w.channel_id FROM watches w WHERE ${wSql} AND w.kind = 'episode' `
    + `AND w.channel_id IS NOT NULL AND w.channel_id != '${UNKNOWN}'`, p).map(([k]) => k as string);
  const info = showInfo(db, keys);
  const airedEps = aired(db, keys, asof(db, r));
  const seen = firstWatches(db, keys, r.end);
  const out: Binge[] = [];
  for (const k of keys) {
    const meta = info.get(k);
    const eps = airedEps.get(k);
    if (!eps?.length || !meta) continue;
    const seasons = new Map<number, [number, number][]>();
    for (const [s, n] of eps) {
      if (!seasons.has(s)) seasons.set(s, []);
      seasons.get(s)!.push([s, n]);
    }
    for (const [s, seasonEps] of seasons) {
      const dates = seasonEps.map(([a, b]) => seen.get(k)!.eps.get(epKey(a, b)) ?? null);
      if (seasonEps.length < MIN_BINGE_EPISODES || dates.includes(null)) continue;
      const sorted = (dates as string[]).slice().sort();
      const [start, end] = [sorted[0]!, sorted[sorted.length - 1]!];
      if (!(r.start <= end && end <= r.end)) continue;
      const days = daysBetween(start, end) + 1;
      out.push({ key: k, title: meta.title!, avatar_url: meta.avatar_url!, season: s, episodes: seasonEps.length, days, start, end,
        per_day: seasonEps.length / days });
    }
  }
  out.sort((a, b) => a.days - b.days || b.episodes - a.episodes || cmpStr(a.end, b.end) || cmpStr(a.key, b.key) || a.season - b.season);
  return out.slice(0, limit);
}

/** Most episodes of one show in a single day. */
export function episodeDays(db: Db, r: Range, f: Filters, limit = 5) {
  const [wSql, p] = where(r, f);
  const rows = db.rows<{ day: string; k: string; episodes: number; time_s: number | null }>(
    `SELECT w.local_date AS day, w.channel_id AS k, COUNT(DISTINCT w.video_id) AS episodes, SUM(${timeExpr(f)}) AS time_s FROM watches w `
    + `WHERE ${wSql} AND w.kind = 'episode' AND w.channel_id IS NOT NULL AND w.channel_id != '${UNKNOWN}' `
    + "GROUP BY w.local_date, w.channel_id ORDER BY episodes DESC, time_s DESC, day LIMIT ?", [...p, limit]);
  const info = showInfo(db, rows.map((x) => x.k));
  return rows.map((row) => ({ date: row.day, key: row.k, title: info.has(row.k) ? info.get(row.k)!.title : row.k,
    avatar_url: info.has(row.k) ? info.get(row.k)!.avatar_url : null, episodes: row.episodes, time_s: row.time_s ?? 0 }));
}

/** Titles watched again on days at least a week apart (the quick download lists each title once: `detectable` says so). */
export function rewatches(db: Db, r: Range, f: Filters, limit = 20) {
  const [wSql, p] = where(r, f);
  const repeats = db.one("SELECT 1 FROM watches GROUP BY video_id HAVING COUNT(*) > 1 LIMIT 1");
  const viewings = new Map<string, string[]>();
  for (const [k, day] of db.tuples(`SELECT w.video_id AS k, w.local_date AS day FROM watches w WHERE ${wSql} `
    + `AND COALESCE(w.channel_id, '') != '${UNKNOWN}' ORDER BY w.video_id, w.local_date`, p)) {
    if (!viewings.has(k as string)) viewings.set(k as string, []);
    const days = viewings.get(k as string)!;
    if (!days.length || daysBetween(days[days.length - 1]!, day as string) >= REWATCH_GAP_DAYS) days.push(day as string);
  }
  const hits = [...viewings.entries()].filter(([, ds]) => ds.length > 1).sort((a, b) => b[1].length - a[1].length || cmpStr(a[0], b[0])).slice(0, limit);
  const items = hits.map(([k, ds]) => ({ key: k, times: ds.length, first: ds[0]!, last: ds[ds.length - 1]!, count: ds.length, time_s: 0 }));
  return { detectable: repeats !== undefined || items.length > 0, items: attach(db, items, VIDEO_INFO) };
}

/** Episodes vs movies: watches, estimated time and distinct titles of each. */
export function split(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const out: Record<string, { count: number; est_s: number; titles: number }> = { episode: { count: 0, est_s: 0, titles: 0 }, movie: { count: 0, est_s: 0, titles: 0 } };
  for (const [kind, cnt, t, titles] of db.tuples(`SELECT w.kind, COUNT(*), SUM(${timeExpr(f)}), COUNT(DISTINCT COALESCE(w.channel_id, w.video_id)) `
    + `FROM watches w WHERE ${wSql} GROUP BY w.kind`, p)) {
    if (kind as string in out) out[kind as string] = { count: num(cnt), est_s: num(t), titles: num(titles) };
  }
  return out;
}

// ------------------------------------------------------------------ cards

export function showCards(db: Db, keys: string[]): Map<string, Record<string, any>> {
  const out = new Map<string, Record<string, any>>();
  if (!keys.length) return out;
  for (const row of db.rows(`SELECT creator_id, title, avatar_url, item_count, extra FROM creators WHERE creator_id IN (${ph(keys.length)})`, keys)) {
    const extra = parse(row.extra);
    out.set(row.creator_id as string, {
      key: row.creator_id, kind: "show", title: row.title, poster: row.avatar_url, backdrop: extra.backdrop ?? null, year: extra.year ?? null,
      seasons: extra.seasons ?? null, genres: extra.topics || [], overview: extra.overview ?? null, episodes_total: row.item_count,
      studios: extra.studios || [], anime_season: extra.anime_season ?? null, score: extra.score ?? null, format: extra.format ?? null,
      simulcast: Boolean(extra.simulcast),
    });
  }
  return out;
}

function movieCards(db: Db, keys: string[]): Map<string, Record<string, any>> {
  const out = new Map<string, Record<string, any>>();
  if (!keys.length) return out;
  const genres = new Map<string, string[]>();
  for (const [item, g] of db.tuples(`SELECT item_id, genre FROM item_genres WHERE item_id IN (${ph(keys.length)}) ORDER BY item_id, genre`, keys)) {
    if (!genres.has(item as string)) genres.set(item as string, []);
    genres.get(item as string)!.push(g as string);
  }
  for (const row of db.rows(`SELECT item_id, title, thumb_small, thumb_large, duration_s, extra FROM items WHERE item_id IN (${ph(keys.length)})`, keys)) {
    const extra = parse(row.extra);
    out.set(row.item_id as string, {
      key: row.item_id, kind: "movie", title: row.title, poster: row.thumb_small, backdrop: row.thumb_large, year: extra.year ?? null,
      runtime_s: row.duration_s, genres: genres.get(row.item_id as string) ?? [], overview: extra.overview ?? null,
    });
  }
  return out;
}

export function topMovies(db: Db, r: Range, f: Filters, limit = 50) {
  const items = attach(db, ranked(db, "w.video_id", r, f, { limit, extraWhere: "w.kind = 'movie'" }), VIDEO_INFO);
  const cards = movieCards(db, items.map((i) => i.key));
  for (const i of items) {   // poster, backdrop, year, runtime and genres for the movie lists
    const c = cards.get(i.key) ?? {};
    Object.assign(i, { poster: c.poster ?? null, backdrop: c.backdrop ?? null, year: c.year ?? null, runtime_s: c.runtime_s ?? null, genres: c.genres ?? [] });
  }
  return items;
}

/** The home page's rows for a period: your #1 show, Top 10 with stats, finished shows, movies, shows new to you. */
export function home(db: Db, r: Range, f: Filters) {
  const prog = new Map(progress(db, r, f, 500).shows.map((s) => [s.key, s]));
  const top = tops.topChannels(db, r, f, 10);
  const movies = topMovies(db, r, f, 10);
  const bounds = dataBounds(db);
  const coversAll = Boolean(bounds) && r.start <= bounds![0];   // over everything every show is "new"
  const fresh = coversAll ? [] : evolution.newDiscoveries(db, r, f, 12).filter((d) => d.channel_id !== UNKNOWN);
  const cards = showCards(db, [...new Set([...prog.keys(), ...top.map((t) => t.key), ...fresh.map((d) => d.channel_id)])]);
  const mcards = movieCards(db, movies.map((m) => m.key));
  const show = (key: string, more: Record<string, unknown> = {}) => {
    const card = cards.get(key);
    if (!card) return null;
    const p = prog.get(key);
    return { ...card, count: p?.count ?? 0, time_s: p?.time_s ?? 0, watched: p?.watched ?? null, total: p?.total ?? null, pct: p?.pct ?? null,
      status: p?.status ?? null, last_watched: p?.last_watched ?? null, ...more };
  };
  // how much of each show you watched dubbed (only platforms that record the audio language)
  const dubbed = new Map(db.tuples(`SELECT w.channel_id, SUM(json_extract(i.extra, '$.dubbed')), COUNT(*) FROM watches w
       JOIN items i ON i.item_id = w.video_id WHERE w.channel_id IS NOT NULL
         AND json_extract(i.extra, '$.dubbed') IS NOT NULL GROUP BY w.channel_id`).map(([k, d, n]) => [k as string, num(d) / num(n)]));
  for (const c of cards.values()) c.dub_share = dubbed.get(c.key) ?? null;
  const top10 = top.map((t) => show(t.key, { count: t.count, time_s: t.time_s, rank: t.rank })).filter((x) => x !== null);
  const finished = [...prog.values()].filter((s) => s.status === "finished")
    .sort((a, b) => cmpStr(b.last_watched, a.last_watched) || cmpStr(b.key, a.key));
  return {
    billboard: top10[0] ?? null,
    top10,
    finished: finished.map((s) => show(s.key)).filter((x) => x !== null),
    movies: movies.filter((m) => mcards.has(m.key)).map((m) => ({ ...mcards.get(m.key)!, count: m.count, time_s: m.time_s, rank: m.rank })),
    new: fresh.map((d) => show(d.channel_id, { first_watched: d.first_watched, count: d.count })).filter((x) => x !== null),
  };
}

// ------------------------------------------------------------------ one show's page

/** Everything about one show across your whole history: header, progress, an episode checklist, pace, similar shows. */
export function showDetail(db: Db, key: string, f: Filters, today: string) {
  const card = showCards(db, [key]).get(key);
  if (!card) return null;
  const bounds = dataBounds(db);
  const asofDay = bounds ? bounds[1] : today;
  const everything = new Range("1900-01-01", asofDay, "All time");
  const prog = progress(db, everything, f, 1000).shows.find((s) => s.key === key) ?? null;

  interface Watched { season: Value; number: Value; label: Value; title: Value; first: string; last: string; times: number; time_s: number;
    pct: number | null; dubbed: boolean | null; thumb: Value }
  const watched = new Map<string, Watched>();
  for (const [item, s, n, label, title, first, last, times, t, length, dubbed, thumb] of db.tuples(
    `SELECT w.video_id, json_extract(i.extra, '$.season_number'), json_extract(i.extra, '$.episode_number'),
            json_extract(i.extra, '$.season'), i.title, MIN(w.local_date), MAX(w.local_date), COUNT(*), SUM(${timeExpr(f)}),
            MAX(w.max_s), json_extract(i.extra, '$.dubbed'), i.thumb_small
     FROM watches w LEFT JOIN items i ON i.item_id = w.video_id
     WHERE w.channel_id = ? AND w.kind = 'episode' GROUP BY w.video_id`, [key])) {
    watched.set(item as string, { season: s ?? null, number: n ?? null, label: label ?? null, title: title ?? null, first: first as string,
      last: last as string, times: num(times), time_s: num(t), pct: length ? Math.min(1, num(t) / (num(length) * num(times))) : null,
      dubbed: dubbed === null || dubbed === undefined ? null : Boolean(dubbed), thumb: thumb ?? null });
  }
  const byNum = new Map<string, Watched>();
  for (const v of watched.values()) {
    const [s, n] = [asInt(v.season), asInt(v.number)];
    if (s !== null && n !== null) byNum.set(epKey(s, n), v);
  }

  const seasons: { season: number; episodes: Record<string, unknown>[]; aired: number; watched: number }[] = [];
  const matched = new Set<string>();
  if (db.hasTable("catalog_episodes")) {
    const bySeason = new Map<number, Record<string, any>[]>();
    for (const [s, n, name, runtime, still, air] of db.tuples("SELECT season, number, name, runtime_min, still, air_date FROM catalog_episodes "
      + "WHERE creator_id = ? AND season > 0 ORDER BY season, number", [key])) {
      const w = byNum.get(epKey(s as number, n as number));
      if (w) matched.add(epKey(s as number, n as number));
      const airDay = ((air as string | null) ?? "").slice(0, 10) || null;
      if (!bySeason.has(s as number)) bySeason.set(s as number, []);
      bySeason.get(s as number)!.push({ number: n, name, runtime_min: runtime, air_date: airDay, aired: !airDay || airDay <= asofDay, still,
        watched: Boolean(w), first: w ? w.first : null, times: w ? w.times : 0, pct: w ? w.pct : null, dubbed: w ? w.dubbed : null });
    }
    for (const [s, eps] of bySeason) {
      const airedEps = eps.filter((e) => e.aired);
      seasons.push({ season: s, episodes: eps, aired: airedEps.length, watched: airedEps.filter((e) => e.watched).length });
    }
  }
  // episodes the catalog's numbering can't place (e.g. One Piece's arcs): listed under Netflix's own season name
  const other = [...watched.values()].filter((v) => !matched.has(`${asInt(v.season)},${asInt(v.number)}`) || asInt(v.season) === null || asInt(v.number) === null)
    .map((v) => ({ title: v.title, season: v.label, first: v.first, times: v.times, pct: v.pct, dubbed: v.dubbed, still: v.thumb }))
    .sort((a, b) => cmpStr(a.first, b.first) || cmpStr((a.title as string) ?? "", (b.title as string) ?? "") || cmpStr((a.season as string) ?? "", (b.season as string) ?? ""));

  const days = db.tuples("SELECT local_date FROM watches WHERE channel_id = ? AND kind = 'episode' GROUP BY local_date ORDER BY 1", [key]).map(([d]) => d as string);
  const topDay = db.one("SELECT local_date, COUNT(DISTINCT video_id) n FROM watches WHERE channel_id = ? AND kind = 'episode' "
    + "GROUP BY local_date ORDER BY n DESC, local_date LIMIT 1", [key]);
  // a season finished over years (started, then picked up again later) isn't a binge
  const fastest = binges(db, everything, f, 500).filter((b) => b.key === key && b.days <= BINGE_MAX_DAYS);
  let fastestSeason: Binge | null = null;
  for (const b of fastest) if (!fastestSeason || b.days < fastestSeason.days || (b.days === fastestSeason.days && b.episodes > fastestSeason.episodes)) fastestSeason = b;
  const pace = {
    days: days.length, first: days[0] ?? null, last: days[days.length - 1] ?? null, per_day: days.length ? watched.size / days.length : 0,
    best_day: topDay ? { date: topDay[0], episodes: topDay[1] } : null, fastest_season: fastestSeason,
    seasons_binged: fastest.slice().sort((a, b) => a.season - b.season),
  };

  // your other shows sharing its genres (most shared genres first, then most watched)
  const mine = new Set<string>(card.genres);
  let similar: Record<string, unknown>[] = [];
  if (mine.size) {
    const others = showCards(db, db.tuples("SELECT DISTINCT channel_id FROM watches WHERE channel_id IS NOT NULL AND channel_id NOT IN (?, ?)", [key, UNKNOWN])
      .map(([k]) => k as string));
    const counts = new Map(db.tuples("SELECT channel_id, COUNT(*) FROM watches WHERE channel_id IS NOT NULL GROUP BY 1").map(([k, n]) => [k as string, num(n)]));
    const scored = [...others.entries()].map(([k, c]) => [(c.genres as string[]).filter((g) => mine.has(g)).length, counts.get(k) ?? 0, c] as const)
      .filter(([shared]) => shared > 0)
      .sort((a, b) => b[0] - a[0] || b[1] - a[1] || cmpStr(a[2].title, b[2].title) || cmpStr(a[2].key, b[2].key));
    similar = scored.slice(0, 10).map(([shared, n, c]) => ({ ...c, count: n, shared }));
  }
  const all = [...watched.values()];
  return {
    show: card, progress: prog, seasons, other_episodes: other, pace, similar,
    time_s: all.reduce((s, v) => s + v.time_s, 0), episodes_watched: watched.size, views: all.reduce((s, v) => s + v.times, 0),
    dub_share: all.length && all.some((v) => v.dubbed !== null) ? all.filter((v) => v.dubbed).length / all.length : null,
  };
}

// ------------------------------------------------------------------ anime (Crunchyroll)

/** Sub vs dub, and simulcast watching (how soon after an episode aired you watched it). */
export function anime(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const sub = { count: 0, time_s: 0 };
  const dub = { count: 0, time_s: 0 };
  const lags: number[] = [];
  const simulShows = new Map<string, number>();
  for (const [dubbed, t, start, airedAt, show] of db.tuples(`SELECT json_extract(i.extra, '$.dubbed'), ${timeExpr(f)}, w.start_epoch, w.published_epoch, w.channel_id
       FROM watches w LEFT JOIN items i ON i.item_id = w.video_id WHERE ${wSql}`, p)) {
    const bucket = dubbed ? dub : sub;
    bucket.count += 1;
    bucket.time_s += num(t);
    if (airedAt && start && (start as number) >= (airedAt as number)) {
      const d = ((start as number) - (airedAt as number)) / 86400;
      lags.push(d);
      if (d <= SIMULCAST_DAYS && show) simulShows.set(show as string, (simulShows.get(show as string) ?? 0) + 1);
    }
  }
  lags.sort((a, b) => a - b);
  const names = showInfo(db, [...simulShows.keys()]);
  const top = [...simulShows.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).slice(0, 5);
  return {
    sub, dub, simulcast: lags.filter((d) => d <= SIMULCAST_DAYS).length, dated: lags.length,
    median_days_after_air: lags.length ? lags[Math.floor(lags.length / 2)]! : null,
    simulcast_shows: top.map(([k, n]) => ({ key: k, title: names.has(k) ? names.get(k)!.title : k, avatar_url: names.has(k) ? names.get(k)!.avatar_url : null, episodes: n })),
  };
}

/** The Anime tab: sub vs dub, simulcast, studios, seasons, formats, scores and tags (series details from AniList). */
export function animePage(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  interface Per { count: number; time_s: number; dub: number; simulcast: number; lags: number[] }
  const per = new Map<string, Per>();
  const months = new Map<string, { sub: number; dub: number }>();
  const lagBuckets: Record<string, number> = { "same week": 0, "within a month": 0, "within a year": 0, "1-5 years": 0, "5+ years": 0 };
  for (const [key, month, dubbed, t, start, airedAt] of db.tuples(`SELECT w.channel_id, w.month, json_extract(i.extra, '$.dubbed'), ${timeExpr(f)}, w.start_epoch, w.published_epoch
       FROM watches w LEFT JOIN items i ON i.item_id = w.video_id WHERE ${wSql} AND w.channel_id IS NOT NULL`, p)) {
    if (!per.has(key as string)) per.set(key as string, { count: 0, time_s: 0, dub: 0, simulcast: 0, lags: [] });
    const s = per.get(key as string)!;
    s.count += 1;
    s.time_s += num(t);
    s.dub += dubbed ? 1 : 0;
    if (!months.has(month as string)) months.set(month as string, { sub: 0, dub: 0 });
    months.get(month as string)![dubbed ? "dub" : "sub"] += 1;
    if (airedAt && start && (start as number) >= (airedAt as number)) {
      const d = ((start as number) - (airedAt as number)) / 86400;
      s.lags.push(d);
      s.simulcast += d <= SIMULCAST_DAYS ? 1 : 0;
      lagBuckets[d <= 7 ? "same week" : d <= 31 ? "within a month" : d <= 365 ? "within a year" : d <= 5 * 365 ? "1-5 years" : "5+ years"]! += 1;
    }
  }
  const cards = showCards(db, [...per.keys()]);
  const card = (k: string) => {
    const c = cards.get(k) ?? { key: k, title: k, poster: null, studios: [], genres: [] };
    const s = per.get(k)!;
    return { key: k, title: c.title, poster: c.poster ?? null, count: s.count, time_s: s.time_s, dub_share: s.count ? s.dub / s.count : null,
      simulcast: s.simulcast, studios: c.studios || [], anime_season: c.anime_season ?? null, score: c.score ?? null, format: c.format ?? null, year: c.year ?? null };
  };
  const metric = (c: { time_s: number; count: number }) => (f.metric === "time" ? c.time_s : c.count);
  const series = [...per.keys()].map(card).sort((a, b) => metric(b) - metric(a) || cmpStr(a.title, b.title) || cmpStr(a.key, b.key));
  const brief = (s: ReturnType<typeof card>) => ({ key: s.key, title: s.title, poster: s.poster, count: s.count });

  const studios = new Map<string, { name: string; count: number; time_s: number; series: ReturnType<typeof brief>[] }>();
  for (const s of series) {
    for (const name of (s.studios as string[]).slice(0, 1)) {   // the main studio
      if (!studios.has(name)) studios.set(name, { name, count: 0, time_s: 0, series: [] });
      const st = studios.get(name)!;
      st.count += s.count;
      st.time_s += s.time_s;
      st.series.push(brief(s));
    }
  }
  const seasonsMap = new Map<string, { season: string; count: number; series: ReturnType<typeof brief>[] }>();
  for (const s of series) {
    if (s.anime_season) {
      if (!seasonsMap.has(s.anime_season)) seasonsMap.set(s.anime_season, { season: s.anime_season, count: 0, series: [] });
      const z = seasonsMap.get(s.anime_season)!;
      z.count += s.count;
      z.series.push(brief(s));
    }
  }
  const order: Record<string, number> = { Winter: 0, Spring: 1, Summer: 2, Fall: 3 };
  const seasonKey = (name: string): [number, number] => {
    const cut = name.lastIndexOf(" ");
    const part = cut >= 0 ? name.slice(0, cut) : "";
    const year = cut >= 0 ? name.slice(cut + 1) : name;
    return [/^\d+$/.test(year) ? parseInt(year, 10) : 0, order[part] ?? 0];
  };
  const decades = new Map<string, number>();
  const formats = new Map<string, number>();
  for (const s of series) {
    const yr = s.anime_season ? seasonKey(s.anime_season)[0] : /^\d+$/.test(String(s.year ?? "")) ? parseInt(String(s.year), 10) : 0;
    if (yr) decades.set(`${Math.floor(yr / 10) * 10}s`, (decades.get(`${Math.floor(yr / 10) * 10}s`) ?? 0) + s.count);
    if (s.format) formats.set(String(s.format).replace(/_/g, " "), (formats.get(String(s.format).replace(/_/g, " ")) ?? 0) + s.count);
  }
  const scored = series.filter((s) => s.score);
  const epsScored = scored.reduce((a, s) => a + s.count, 0);
  const tags = new Map<string, number>();
  for (const k of per.keys()) {
    const extra = db.one("SELECT extra FROM creators WHERE creator_id = ?", [k]);
    for (const t of extra ? ((parse(extra[0]).tags as string[]) ?? []) : []) tags.set(t, (tags.get(t) ?? 0) + per.get(k)!.count);
  }
  const all = [...per.values()];
  const allLags = all.flatMap((s) => s.lags).sort((a, b) => a - b);
  return {
    series_count: series.length,
    sub_dub: {
      sub: all.reduce((a, s) => a + s.count - s.dub, 0), dub: all.reduce((a, s) => a + s.dub, 0),
      sub_time_s: all.filter((s) => s.count).reduce((a, s) => a + s.time_s * (1 - s.dub / s.count), 0),
      dub_time_s: all.filter((s) => s.count).reduce((a, s) => a + s.time_s * (s.dub / s.count), 0),
    },
    sub_dub_months: [...months.entries()].sort((a, b) => cmpStr(a[0], b[0])).map(([month, v]) => ({ month, ...v })),
    series,
    simulcast: { episodes: all.reduce((a, s) => a + s.simulcast, 0), dated: allLags.length,
      median_days: allLags.length ? allLags[Math.floor(allLags.length / 2)]! : null, buckets: lagBuckets,
      series: series.slice().sort((a, b) => b.simulcast - a.simulcast || cmpStr(a.title, b.title) || cmpStr(a.key, b.key)).filter((s) => s.simulcast).slice(0, 8) },
    studios: [...studios.values()].sort((a, b) => metric(b) - metric(a) || cmpStr(a.name, b.name)).slice(0, 12),
    seasons: [...seasonsMap.values()].sort((a, b) => { const [x, y] = [seasonKey(a.season), seasonKey(b.season)]; return y[0] - x[0] || y[1] - x[1]; }),
    decades: [...decades.entries()].map(([decade, count]) => ({ decade, count })).sort((a, b) => cmpStr(a.decade, b.decade)),
    formats: [...formats.entries()].map(([format, count]) => ({ format, count })).sort((a, b) => b.count - a.count || cmpStr(a.format, b.format)),
    scores: { average: epsScored ? pyRound(scored.reduce((a, s) => a + (s.score as number) * s.count, 0) / epsScored) : null,
      best: scored.slice().sort((a, b) => (b.score as number) - (a.score as number) || cmpStr(a.title, b.title) || cmpStr(a.key, b.key)).slice(0, 5),
      worst: scored.slice().sort((a, b) => (a.score as number) - (b.score as number) || cmpStr(a.title, b.title) || cmpStr(a.key, b.key)).slice(0, 3) },
    tags: [...tags.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || cmpStr(a.tag, b.tag)).slice(0, 15),
  };
}
