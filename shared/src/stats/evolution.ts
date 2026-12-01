/** How taste changed: #1 per year, bar race, discoveries, loyalty, fell off, mix by year (port of stats/evolution.py). */
import { type Db, num, type Value } from "./db";
import { EVER, type Filters, NAMELESS_SHOW, type Range, StatsError, timeExpr, where } from "./common";
import { addDays, cmpStr } from "./py";

function channelNames(db: Db, ids: string[]): Map<string, { title: Value; avatar_url: Value }> {
  if (!ids.length) return new Map();
  return new Map(db.tuples(`SELECT creator_id, title, avatar_url FROM creators WHERE creator_id IN (${ids.map(() => "?").join(",")})`, ids)
    .map(([cid, title, avatar]) => [cid as string, { title: title ?? null, avatar_url: avatar ?? null }]));
}

const metricSql = (f: Filters) => (f.metric === "time" ? `SUM(${timeExpr(f)})` : "COUNT(*)");

export function topChannelPerYear(db: Db, f: Filters) {
  const [wSql, p] = where(EVER, f);
  const best = new Map<number, [string, number, number, number]>();
  for (const [year, cid, n, t] of db.tuples(`SELECT w.year, w.channel_id, COUNT(*), SUM(${timeExpr(f)}) FROM watches w `
    + `WHERE ${wSql} AND w.channel_id IS NOT NULL AND w.channel_id != '${NAMELESS_SHOW}' GROUP BY 1, 2`, p)) {
    const y = year as number;
    const id = cid as string;
    const val = f.metric === "time" ? num(t) : num(n);
    const b = best.get(y);
    if (!b || val > b[3] || (val === b[3] && cmpStr(id, b[0]) < 0)) best.set(y, [id, num(n), num(t), val]);
  }
  const names = channelNames(db, [...best.values()].map((b) => b[0]));
  return [...best.entries()].sort((a, b) => a[0] - b[0])
    .map(([y, b]) => ({ year: y, channel_id: b[0], count: b[1], time_s: b[2], ...names.get(b[0]) }));
}

/** Cumulative count (or time) per channel per month, for channels that were ever top N. */
export function barRace(db: Db, r: Range, f: Filters, topN = 10) {
  const [wSql, p] = where(r, f);
  const per = new Map<string, Map<string, number>>();
  const months: string[] = [];
  for (const [month, cid, val] of db.tuples(`SELECT w.month, w.channel_id, ${metricSql(f)} FROM watches w `
    + `WHERE ${wSql} AND w.channel_id IS NOT NULL AND w.channel_id != '${NAMELESS_SHOW}' GROUP BY 1, 2 ORDER BY 1`, p)) {
    const m = month as string;
    if (!months.length || months[months.length - 1] !== m) months.push(m);
    if (!per.has(m)) per.set(m, new Map());
    per.get(m)!.set(cid as string, num(val));
  }
  const cum = new Map<string, number>();
  const frames = [];
  const everTop = new Set<string>();
  for (const m of months) {
    for (const [cid, v] of per.get(m)!) cum.set(cid, (cum.get(cid) ?? 0) + v);
    const top = [...cum.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).slice(0, topN);
    for (const [c] of top) everTop.add(c);
    frames.push({ month: m, top: top.map(([c, v]) => ({ channel_id: c, value: v })) });
  }
  return { metric: f.metric, frames, channels: Object.fromEntries(channelNames(db, [...everTop].sort(cmpStr))) };
}

/** Channels first watched (ever) inside the range, ranked by how much you watched them there. */
export function newDiscoveries(db: Db, r: Range, f: Filters, limit = 30) {
  const [wSql, p] = where(r, f);
  const rows = db.tuples(`
    WITH firsts AS (SELECT channel_id, MIN(local_date) AS first FROM watches
                    WHERE channel_id IS NOT NULL AND channel_id != '${NAMELESS_SHOW}' GROUP BY channel_id)
    SELECT w.channel_id, fi.first, COUNT(*) n, SUM(${timeExpr(f)}) t FROM watches w
    JOIN firsts fi ON fi.channel_id = w.channel_id
    WHERE ${wSql} AND fi.first BETWEEN ? AND ?
    GROUP BY w.channel_id ORDER BY ${f.metric === "time" ? "t" : "n"} DESC, w.channel_id LIMIT ?`, [...p, ...r.params(), limit]);
  const names = channelNames(db, rows.map((x) => x[0] as string));
  return rows.map(([cid, first, n, t]) => ({ channel_id: cid as string, first_watched: first as string, count: num(n), time_s: num(t),
    ...names.get(cid as string) }));
}

/** Channels watched (at least `minPerYear` times) in the most distinct years. */
export function loyalty(db: Db, f: Filters, minPerYear = 3, limit = 30) {
  const [wSql, p] = where(EVER, f);
  const rows = db.tuples(`
    SELECT channel_id, COUNT(*) AS years, SUM(n) AS total, MIN(year), MAX(year),
           GROUP_CONCAT(year) FROM (
        SELECT w.channel_id, w.year, COUNT(*) n FROM watches w
        WHERE ${wSql} AND w.channel_id IS NOT NULL AND w.channel_id != '${NAMELESS_SHOW}' GROUP BY 1, 2 HAVING n >= ?)
    GROUP BY channel_id ORDER BY years DESC, total DESC, channel_id LIMIT ?`, [...p, minPerYear, limit]);
  const names = channelNames(db, rows.map((x) => x[0] as string));
  return rows.map(([cid, y, total, fy, ly, yl]) => ({
    channel_id: cid as string, years: num(y), count: num(total), first_year: num(fy), last_year: num(ly),
    year_list: String(yl).split(",").map(Number).sort((a, b) => a - b), ...names.get(cid as string),
  }));
}

/** Channels you watched a lot before the last `recentDays` and (almost) not since. */
export function fellOff(db: Db, f: Filters, today: string, asof: string | null = null, recentDays = 365, minBefore = 30, limit = 30) {
  const [wSql, p] = where(EVER, f);
  if (asof === null) asof = (db.value("SELECT MAX(local_date) FROM watches") as string | null) ?? today;
  const cutoff = addDays(asof, -recentDays);
  const rows = db.tuples(`
    SELECT w.channel_id, SUM(w.local_date < ?) AS before, SUM(w.local_date >= ?) AS recent,
           MAX(w.local_date) AS last, MIN(w.local_date) AS first,
           (SELECT year FROM watches w2 WHERE w2.channel_id = w.channel_id
            GROUP BY year ORDER BY COUNT(*) DESC, year DESC LIMIT 1) AS peak_year
    FROM watches w WHERE ${wSql} AND w.channel_id IS NOT NULL AND w.channel_id != '${NAMELESS_SHOW}' GROUP BY 1
    HAVING before >= ? AND recent <= MAX(2, before * 0.05)
    ORDER BY before DESC, w.channel_id LIMIT ?`, [cutoff, cutoff, ...p, minBefore, limit]);
  const names = channelNames(db, rows.map((x) => x[0] as string));
  return rows.map(([cid, b, rc, last, first, peak]) => ({ channel_id: cid as string, count_before: num(b), count_recent: num(rc),
    last_watched: last as string, first_watched: first as string, peak_year: peak as number | null, ...names.get(cid as string) }));
}

/** Share of each category (or genre) per year; smaller ones are folded into 'Other'. */
export function mixByYear(db: Db, f: Filters, kind = "category", top = 8) {
  const [wSql, p] = where(EVER, f);
  let q: string;
  if (kind === "category") {
    q = `SELECT w.year, COALESCE(c.title, 'Unknown'), COUNT(*), SUM(${timeExpr(f)}) FROM watches w `
      + `LEFT JOIN categories c ON c.category_id = w.category_id WHERE ${wSql} GROUP BY 1, 2`;
  } else if (kind === "genre") {
    q = `SELECT w.year, t.genre, COUNT(*), SUM(${timeExpr(f)}) FROM watches w `
      + `JOIN item_genres t ON t.item_id = w.video_id WHERE ${wSql} GROUP BY 1, 2`;
  } else {
    throw new StatsError(400, "kind must be category or genre");
  }
  const data = new Map<number, Map<string, number>>();
  const totals = new Map<string, number>();
  for (const [year, name, n, t] of db.tuples(q, p)) {
    const v = f.metric === "time" ? num(t) : num(n);
    if (!data.has(year as number)) data.set(year as number, new Map());
    data.get(year as number)!.set(name as string, v);
    totals.set(name as string, (totals.get(name as string) ?? 0) + v);
  }
  const keep = [...totals.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).map(([n]) => n)
    .filter((n) => n !== "Unknown").slice(0, top);
  const years = [...data.keys()].sort((a, b) => a - b);
  const series: Record<string, number[]> = {};
  for (const name of keep) series[name] = years.map((y) => data.get(y)!.get(name) ?? 0);
  series.Other = years.map((y) => [...data.get(y)!.entries()].filter(([k]) => !keep.includes(k)).reduce((s, [, v]) => s + v, 0));
  return { kind, metric: f.metric, years, series };
}
