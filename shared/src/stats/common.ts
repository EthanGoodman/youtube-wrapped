/** Shared pieces for stats: date ranges, filters, ranked lists with rank change (port of stats/common.py). */
import { type Db, type Params, type Value, num } from "./db";
import { addDays, daysBetween, isIsoDay, ymd } from "./py";

export const ALL_BUCKETS = ["long", "short", "music", "unknown"] as const;
export type Bucket = (typeof ALL_BUCKETS)[number];
export const MIN_YEAR = 1970;
export const MAX_YEAR = 2100;
export const NAMELESS_SHOW = "show:unknown-show";
export const UNDATED_TABLE = "undated_watches";

export class StatsError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
const bad = (message: string) => new StatsError(400, message);

export function checkYear(y: number): number {
  if (!(y >= MIN_YEAR && y <= MAX_YEAR)) throw bad(`year must be between ${MIN_YEAR} and ${MAX_YEAR}`);
  return y;
}

/** Inclusive local-date range. */
export class Range {
  constructor(readonly start: string, readonly end: string, readonly label = "") {}
  get days(): number {
    return daysBetween(this.start, this.end) + 1;
  }
  /** The equal-length period right before this one. */
  previous(): Range {
    const end = addDays(this.start, -1);
    return new Range(addDays(end, -(this.days - 1)), end, "previous");
  }
  params(): [string, string] {
    return [this.start, this.end];
  }
  toDict() {
    return { start: this.start, end: this.end, days: this.days, label: this.label };
  }
}

export const EVER = new Range("1970-01-01", "9999-12-31");

export function watchesForTotals(db: Db, r: Range): string {
  const lifetime = r.label === "All time" || r.start <= "1970-01-01";
  if (!lifetime || !db.hasTable(UNDATED_TABLE)) return "watches";
  return `(SELECT * FROM watches UNION ALL SELECT * FROM ${UNDATED_TABLE})`;
}

/** First and last day with play. */
export function dataBounds(db: Db): [string, string] | null {
  const src = db.hasTable(UNDATED_TABLE)
    ? `(SELECT local_date FROM watches UNION ALL SELECT local_date FROM ${UNDATED_TABLE})` : "watches";
  const row = db.one(`SELECT MIN(local_date), MAX(local_date) FROM ${src}`) ?? [];
  const days = row.filter((d): d is string => typeof d === "string" && d !== "");
  const span = db.getMeta("activity_span");
  if (span) days.push(...span.split(",").filter(Boolean));
  if (!days.length) return null;
  days.sort();
  return [days[0]!, days[days.length - 1]!];
}

/** Presets: 4w, 6m, 12m, this_year, all, custom, or a year like '2021'. */
export function resolveRange(db: Db, preset = "all", start: string | null = null, end: string | null = null,
  today: string): Range {
  const bounds = dataBounds(db) ?? [today, today];
  if (preset === "12m") return new Range(addDays(today, -364), today, "Last 12 months");
  if (preset === "4w") return new Range(addDays(today, -27), today, "Last 4 weeks");
  if (preset === "6m") return new Range(addDays(today, -182), today, "Last 6 months");
  if (preset === "this_year") return new Range(ymd(+today.slice(0, 4), 1, 1), today, today.slice(0, 4));
  if (/^\d{4}$/.test(preset)) {
    const y = checkYear(+preset);
    const last = today > bounds[1] ? today : bounds[1];
    const dec31 = ymd(y, 12, 31);
    return new Range(ymd(y, 1, 1), dec31 < last ? dec31 : last, preset);
  }
  if (preset === "custom") {
    if (!start || !end) throw bad("custom range needs start and end");
    if (!isIsoDay(start) || !isIsoDay(end)) throw bad("dates must be YYYY-MM-DD");
    let [s, e] = [start, end];
    checkYear(+s.slice(0, 4));
    checkYear(+e.slice(0, 4));
    if (e < s) [s, e] = [e, s];
    return new Range(s, e, `${s} – ${e}`);
  }
  if (preset === "all") return new Range(bounds[0], bounds[1], "All time");
  throw bad(`unknown range preset: ${preset}`);
}

export class Filters {
  readonly buckets: readonly string[];
  readonly exclude_bg_time: boolean;
  readonly metric: "count" | "time";
  constructor(opts: { buckets?: readonly string[]; exclude_bg_time?: boolean; metric?: string } = {}) {
    this.buckets = opts.buckets ?? ALL_BUCKETS;
    this.exclude_bg_time = opts.exclude_bg_time ?? true;
    const metric = opts.metric ?? "count";
    if (metric !== "count" && metric !== "time") throw bad("metric must be count or time");
    this.metric = metric;
    if (!this.buckets.length || this.buckets.some((b) => !(ALL_BUCKETS as readonly string[]).includes(b))) {
      throw bad(`buckets must be a subset of ('long', 'short', 'music', 'unknown')`);
    }
  }
  with(opts: { buckets?: readonly string[]; metric?: string }): Filters {
    return new Filters({ buckets: opts.buckets ?? this.buckets, exclude_bg_time: this.exclude_bg_time, metric: opts.metric ?? this.metric });
  }
}

export function timeExpr(f: Filters, alias = "w"): string {
  return f.exclude_bg_time ? `(CASE WHEN ${alias}.is_background = 1 THEN 0 ELSE ${alias}.est_s END)` : `${alias}.est_s`;
}

export function maxExpr(f: Filters, alias = "w"): string {
  return f.exclude_bg_time
    ? `(CASE WHEN ${alias}.is_background = 1 THEN 0 ELSE COALESCE(${alias}.max_s, 0) END)` : `COALESCE(${alias}.max_s, 0)`;
}

export function where(r: Range, f: Filters, alias = "w"): [string, Value[]] {
  let sql = `${alias}.local_date BETWEEN ? AND ?`;
  const params: Value[] = [...r.params()];
  if (new Set(f.buckets).size !== ALL_BUCKETS.length) {
    sql += ` AND ${alias}.bucket IN (${f.buckets.map(() => "?").join(",")})`;
    params.push(...f.buckets);
  }
  return [sql, params];
}

interface RankedBase {
  key: string;
  count: number;
  time_s: number;
  shorts: number;
}

export interface RankedItem extends RankedBase {
  share: number;
  rank: number;
  prev_rank: number | null;
  rank_change: number | null;
  comparable: boolean;
  is_new: boolean;
  [k: string]: unknown;
}

export interface RankOpts {
  limit?: number;
  joins?: string;
  extraWhere?: string;
  extraParams?: Params;
  compare?: boolean;
  preAggregateByVideo?: boolean;
}

/** Rank `keySql` values by count or estimated time within a range (see common.py `ranked`). */
export function ranked(db: Db, keySql: string, r: Range, f: Filters, o: RankOpts = {}): RankedItem[] {
  const { limit = 50, joins = "", extraWhere = "", extraParams = [], compare = true, preAggregateByVideo = false } = o;
  const run = (rng: Range, lim: number | null): [RankedBase[], number] => {
    const [wSql, params] = where(rng, f);
    const rowsSrc = watchesForTotals(db, rng);
    const order = f.metric === "time" ? "time_s" : "cnt";
    let src: string, cnt: string, tsum: string, shorts: string, whereSql: string;
    if (preAggregateByVideo) {
      src = `(SELECT w.video_id, COUNT(*) AS n, SUM(${timeExpr(f)}) AS t, SUM(w.bucket = 'short') AS sh FROM ${rowsSrc} w `
        + `WHERE ${wSql} GROUP BY w.video_id) pv ${joins}`;
      [cnt, tsum, shorts, whereSql] = ["SUM(pv.n)", "SUM(pv.t)", "SUM(pv.sh)", "1=1"];
    } else {
      src = `${rowsSrc} w ${joins}`;
      [cnt, tsum, shorts, whereSql] = ["COUNT(*)", `SUM(${timeExpr(f)})`, "SUM(w.bucket = 'short')", wSql];
    }
    if (extraWhere) whereSql += ` AND ${extraWhere}`;
    const q = `SELECT ${keySql} AS k, ${cnt} AS cnt, ${tsum} AS time_s, ${shorts} AS shorts FROM ${src} `
      + `WHERE ${whereSql} AND ${keySql} IS NOT NULL GROUP BY k ORDER BY ${order} DESC, k `
      + (lim ? `LIMIT ${Math.trunc(lim)}` : "");
    const rows = db.tuples(q, [...params, ...extraParams]);
    const tot = preAggregateByVideo || !extraWhere
      ? db.one(`SELECT COUNT(*), SUM(${timeExpr(f)}) FROM ${rowsSrc} w WHERE ${wSql}`, params)!
      : db.one(`SELECT COUNT(*), SUM(${timeExpr(f)}) FROM ${rowsSrc} w ${joins} WHERE ${wSql} AND ${extraWhere}`,
        [...params, ...extraParams])!;
    const total = num(f.metric === "time" ? tot[1] : tot[0]);
    return [rows.map(([k, c, t, s]) => ({ key: k as string, count: num(c), time_s: num(t), shorts: num(s) })), total];
  };

  const [cur, total] = run(r, limit);
  let prevRank = new Map<string, number>();
  let comparable = false;
  if (compare) {
    const [prev] = run(r.previous(), Math.max(limit * 4, 200));
    prevRank = new Map(prev.map((p, i) => [p.key, i + 1]));
    comparable = prev.length > 0;
  }
  return cur.map((item, i) => {
    const val = f.metric === "time" ? item.time_s : item.count;
    const pr = prevRank.get(item.key) ?? null;
    return {
      ...item, share: total ? val / total : 0, rank: i + 1, prev_rank: pr,
      rank_change: pr ? pr - (i + 1) : null, comparable, is_new: comparable && pr === null,
    };
  });
}

export function pctChange(cur: number | null, prev: number | null): number | null {
  if (!prev) return null;
  return (cur ?? 0) / prev - 1;
}
