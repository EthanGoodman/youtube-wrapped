/** Records and fun stats (port of stats/records.py). */
import { type Db, num } from "./db";
import { EVER, type Filters, type Range, timeExpr, where } from "./common";
import { watchInfo } from "./overview";
import { addDays, daysBetween, pyRound, utcIso } from "./py";

export const MILESTONES = [1, 100, 500, 1000, 2500, 5000, 10000, 25000, 50000, 75000, 100000, 150000, 200000];

/** Longest run of consecutive days. `days` must be sorted and unique. */
export function longestStreak(days: string[]) {
  if (!days.length) return null;
  let [bestLen, bestStart, curLen, curStart] = [1, days[0]!, 1, days[0]!];
  for (let i = 1; i < days.length; i++) {
    if (daysBetween(days[i - 1]!, days[i]!) === 1) curLen += 1;
    else [curLen, curStart] = [1, days[i]!];
    if (curLen > bestLen) [bestLen, bestStart] = [curLen, curStart];
  }
  return { days: bestLen, start: bestStart, end: addDays(bestStart, bestLen - 1) };
}

/** Streak still alive on `asof` (its last day is asof or the day before). */
export function currentStreak(all: string[], asof: string) {
  const days = all.filter((d) => d <= asof);
  if (!days.length || daysBetween(days[days.length - 1]!, asof) > 1) return { days: 0, start: null, end: null };
  let i = days.length - 1;
  while (i > 0 && daysBetween(days[i - 1]!, days[i]!) === 1) i -= 1;
  return { days: days.length - i, start: days[i]!, end: days[days.length - 1]! };
}

/** Longest run of days with no watching, between two active days. */
export function longestBreak(days: string[]) {
  let best: { days: number; start: string; end: string } | null = null;
  for (let i = 1; i < days.length; i++) {
    const gap = daysBetween(days[i - 1]!, days[i]!) - 1;
    if (gap > 0 && (best === null || gap > best.days)) best = { days: gap, start: addDays(days[i - 1]!, 1), end: addDays(days[i]!, -1) };
  }
  return best;
}

function activeDays(db: Db, r: Range, f: Filters): string[] {
  const [wSql, p] = where(r, f);
  return db.tuples(`SELECT DISTINCT w.local_date FROM watches w WHERE ${wSql} ORDER BY 1`, p).map(([d]) => d as string);
}

export function streaks(db: Db, r: Range, f: Filters, today: string) {
  const days = activeDays(db, r, f);
  const asof = today < r.end ? today : r.end;
  return { longest: longestStreak(days), current: currentStreak(days, asof), longest_break: longestBreak(days) };
}

export function biggestDays(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const out: Record<string, { date: string; count: number; time_s: number } | null> = {};
  for (const [key, order] of [["by_count", "n"], ["by_time", "t"]] as const) {
    const row = db.one(`SELECT w.local_date, COUNT(*) n, SUM(${timeExpr(f)}) t FROM watches w `
      + `WHERE ${wSql} GROUP BY 1 ORDER BY ${order} DESC, 1 LIMIT 1`, p);
    out[key] = row ? { date: row[0] as string, count: num(row[1]), time_s: num(row[2]) } : null;
  }
  return out as { by_count: { date: string; count: number; time_s: number } | null; by_time: { date: string; count: number; time_s: number } | null };
}

/** Longest binge: the session with the most estimated time. */
export function longestSession(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const row = db.one(`
    SELECT w.session_id, COUNT(*), SUM(${timeExpr(f)}) t, MIN(w.start_epoch), MAX(w.start_epoch + w.est_s),
           MIN(w.local_iso), MIN(w.entry_id)
    FROM watches w WHERE ${wSql} GROUP BY w.session_id ORDER BY t DESC, MIN(w.start_epoch) LIMIT 1`, p);
  if (!row) return null;
  const [sid, n, t, start, end, startIso] = row;
  const ch = db.one(`SELECT cr.title, COUNT(*) FROM watches w
    LEFT JOIN creators cr ON cr.creator_id = w.channel_id
    WHERE w.session_id = ? AND ${wSql} GROUP BY w.channel_id ORDER BY 2 DESC, cr.title LIMIT 1`, [sid!, ...p]);
  return { session_id: sid as number, videos: num(n), time_s: num(t), span_s: num(end) - num(start), start: startIso as string,
    top_channel: ch ? ch[0] as string | null : null };
}

/** Latest-night watch (midnight to 5am) and earliest morning (5am to noon). */
export function nightOwl(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const late = db.one(`SELECT w.entry_id FROM watches w WHERE ${wSql} AND w.local_minute < 300 `
    + "ORDER BY w.local_minute DESC, w.start_epoch DESC LIMIT 1", p);
  const early = db.one(`SELECT w.entry_id FROM watches w WHERE ${wSql} AND w.local_minute BETWEEN 300 AND 719 `
    + "ORDER BY w.local_minute, w.start_epoch DESC LIMIT 1", p);
  return { latest_night: late ? watchInfo(db, late[0] as number) : null,
    earliest_morning: early ? watchInfo(db, early[0] as number) : null };
}

/** Most videos from one channel in a single day. */
export function channelDayRecord(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const row = db.one(`
    SELECT w.local_date, w.channel_id, COUNT(*) n, SUM(${timeExpr(f)}) FROM watches w
    WHERE ${wSql} AND w.channel_id IS NOT NULL GROUP BY 1, 2 ORDER BY n DESC, 1 LIMIT 1`, p);
  if (!row) return null;
  const found = db.one("SELECT title FROM creators WHERE creator_id = ?", [row[1]!]);
  return { date: row[0] as string, channel_id: row[1] as string, channel: found ? found[0] as string | null : null,
    count: num(row[2]), time_s: num(row[3]) };
}

/** Your 1st, 100th, 1,000th … watch (all time, ignoring the range). */
export function milestones(db: Db, f: Filters) {
  const [wSql, p] = where(EVER, f);
  const total = num(db.value(`SELECT COUNT(*) FROM watches w WHERE ${wSql}`, p));
  const out = [];
  for (const n of MILESTONES) {
    if (n > total) break;
    const eid = db.value(`SELECT w.entry_id FROM watches w WHERE ${wSql} ORDER BY w.start_epoch, w.entry_id LIMIT 1 OFFSET ?`, [...p, n - 1]);
    out.push({ n, ...watchInfo(db, eid as number) });
  }
  return out;
}

/** Oldest video watched (by upload date) and 'early bird' watches within an hour of upload. */
export function videoAge(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const oldest = db.one(`SELECT w.entry_id, w.published_epoch FROM watches w WHERE ${wSql} `
    + "AND w.published_epoch IS NOT NULL ORDER BY w.published_epoch LIMIT 1", p);
  const early = `FROM watches w WHERE ${wSql} AND w.start_epoch - w.published_epoch BETWEEN 0 AND 3600`;
  const n = num(db.value(`SELECT COUNT(*) ${early}`, p));
  const fastest = db.one(`SELECT w.entry_id, w.start_epoch - w.published_epoch d ${early} ORDER BY d LIMIT 1`, p);
  return {
    oldest: oldest ? { ...watchInfo(db, oldest[0] as number), published_at: utcIso(oldest[1] as number) } : null,
    early_bird_count: n,
    fastest: fastest ? { ...watchInfo(db, fastest[0] as number), seconds_after_upload: pyRound(fastest[1] as number) } : null,
  };
}

/** Things that aren't watches: ads, unavailable videos, surveys (YouTube's entries only). */
export function oddCounts(db: Db, r: Range) {
  if (!db.hasTable("entries")) return { ads: 0, ad_impressions: 0, ad_clicks: 0, unavailable: 0, surveys: 0, posts: 0 };
  const counts = new Map(db.tuples("SELECT kind, COUNT(*) FROM entries WHERE local_date BETWEEN ? AND ? GROUP BY kind", r.params())
    .map(([k, n]) => [k as string, num(n)]));
  return { ads: counts.get("ad") ?? 0, ad_impressions: counts.get("ad_impression") ?? 0, ad_clicks: counts.get("ad_click") ?? 0,
    unavailable: counts.get("unavailable") ?? 0, surveys: counts.get("survey") ?? 0, posts: counts.get("post") ?? 0 };
}

export function records(db: Db, r: Range, f: Filters, today: string) {
  return {
    biggest_day: biggestDays(db, r, f),
    longest_session: longestSession(db, r, f),
    streaks: streaks(db, r, f, today),
    ...nightOwl(db, r, f),
    channel_day: channelDayRecord(db, r, f),
    ...videoAge(db, r, f),
    counts: oddCounts(db, r),
  };
}
