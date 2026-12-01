/** When you watch: clock, weekday x hour heatmap, calendar, monthly, weekday vs weekend (port of stats/patterns.py). */
import { type Db, num } from "./db";
import { type Filters, type Range, timeExpr, where } from "./common";
import { addDays, weekday } from "./py";

export function clock(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const got = new Map(db.tuples(`SELECT w.local_hour, COUNT(*), SUM(${timeExpr(f)}) FROM watches w WHERE ${wSql} GROUP BY 1`, p)
    .map(([h, n, t]) => [h as number, [num(n), num(t)]]));
  return Array.from({ length: 24 }, (_, h) => ({ hour: h, count: got.get(h)?.[0] ?? 0, time_s: got.get(h)?.[1] ?? 0 }));
}

/** grid[dow][hour]; dow 0 = Monday. */
export function heatmap(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const count = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const time_s = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const [d, h, n, t] of db.tuples(`SELECT w.local_dow, w.local_hour, COUNT(*), SUM(${timeExpr(f)}) FROM watches w `
    + `WHERE ${wSql} GROUP BY 1, 2`, p)) {
    count[d as number]![h as number] = num(n);
    time_s[d as number]![h as number] = num(t);
  }
  return { count, time_s };
}

/** One entry per day in the range (zeros included). */
export function calendar(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const got = new Map(db.tuples(`SELECT w.local_date, COUNT(*), SUM(${timeExpr(f)}) FROM watches w WHERE ${wSql} GROUP BY 1`, p)
    .map(([d, n, t]) => [d as string, [num(n), num(t)]]));
  const out = [];
  for (let day = r.start; day <= r.end; day = addDays(day, 1)) {
    const [n, t] = got.get(day) ?? [0, 0];
    out.push({ date: day, count: n, time_s: t });
  }
  return out;
}

export function monthly(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const got = new Map(db.tuples(`
    SELECT w.month, COUNT(*), SUM(${timeExpr(f)}),
           SUM(w.bucket = 'long'), SUM(w.bucket = 'short'), SUM(w.bucket = 'music'), SUM(w.bucket = 'unknown')
    FROM watches w WHERE ${wSql} GROUP BY 1 ORDER BY 1`, p).map(([m, ...rest]) => [m as string, rest.map(num)]));
  const out = [];
  let [y, m] = [+r.start.slice(0, 4), +r.start.slice(5, 7)];
  const [ey, em] = [+r.end.slice(0, 4), +r.end.slice(5, 7)];
  while (y < ey || (y === ey && m <= em)) {
    const key = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    const [n, t, lo, sh, mu, un] = got.get(key) ?? [0, 0, 0, 0, 0, 0];
    out.push({ month: key, count: n!, time_s: t!, long: lo!, short: sh!, music: mu!, unknown: un! });
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
  }
  return out;
}

export function weekdayWeekend(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const tot: Record<string, [number, number]> = { weekday: [0, 0], weekend: [0, 0] };
  for (const [kind, n, t] of db.tuples(`SELECT CASE WHEN w.local_dow >= 5 THEN 'weekend' ELSE 'weekday' END, COUNT(*), `
    + `SUM(${timeExpr(f)}) FROM watches w WHERE ${wSql} GROUP BY 1`, p)) {
    tot[kind as string] = [num(n), num(t)];
  }
  const days: Record<string, number> = { weekday: 0, weekend: 0 };
  for (let day = r.start; day <= r.end; day = addDays(day, 1)) days[weekday(day) >= 5 ? "weekend" : "weekday"]! += 1;
  const out: Record<string, object> = {};
  for (const k of ["weekday", "weekend"]) {
    const [n, t] = tot[k]!;
    const d = days[k]!;
    out[k] = { count: n, time_s: t, days: d, avg_count_per_day: d ? n / d : 0, avg_time_s_per_day: d ? t / d : 0 };
  }
  return out;
}
