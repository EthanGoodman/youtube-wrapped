/** Overview numbers for a range, with comparison against the previous equal period (port of stats/overview.py). */
import { type Db, num } from "./db";
import { ALL_BUCKETS, EVER, Filters, maxExpr, pctChange, type Range, timeExpr, watchesForTotals, where } from "./common";

function totals(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const row = db.one(`
    SELECT COUNT(*), COUNT(DISTINCT w.video_id), COUNT(DISTINCT w.channel_id),
           COALESCE(SUM(${timeExpr(f)}), 0), COALESCE(SUM(${maxExpr(f)}), 0),
           COUNT(DISTINCT w.local_date),
           SUM(w.is_background), COALESCE(SUM(CASE WHEN w.is_background = 1 THEN w.est_s END), 0),
           SUM(w.duration_s IS NULL)
    FROM ${watchesForTotals(db, r)} w WHERE ${wSql}`, p)!;
  const [videos, uniqV, uniqC, est, mx, active, bg, bgS, unknown] = row.map(num) as number[];
  const days = r.days;
  return {
    videos: videos!, unique_videos: uniqV!, unique_channels: uniqC!,
    est_s: est!, max_s: mx!, active_days: active!, days,
    pct_days_active: days ? active! / days : 0,
    avg_videos_per_day: days ? videos! / days : 0,
    avg_est_s_per_day: days ? est! / days : 0,
    background_videos: bg!, background_s: bgS!,
    unknown_duration_videos: unknown!,
  };
}

function split(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, new Filters({ exclude_bg_time: f.exclude_bg_time }));
  const out: Record<string, { videos: number; est_s: number }> = {};
  for (const b of ALL_BUCKETS) out[b] = { videos: 0, est_s: 0 };
  for (const [b, n, t] of db.tuples(`SELECT w.bucket, COUNT(*), SUM(${timeExpr(f)}) FROM watches w WHERE ${wSql} GROUP BY 1`, p)) {
    out[b as string] = { videos: num(n), est_s: num(t) };
  }
  return out;
}

function edgeWatch(db: Db, r: Range, f: Filters, order: "ASC" | "DESC") {
  const [wSql, p] = where(r, f);
  const hit = db.one(`SELECT w.entry_id FROM watches w WHERE ${wSql} ORDER BY w.start_epoch ${order}, w.entry_id ${order} LIMIT 1`, p);
  return hit ? watchInfo(db, hit[0] as number) : null;
}

/** Display info for one watch. */
export function watchInfo(db: Db, entryId: number) {
  return db.oneRow(`
    SELECT w.entry_id, w.video_id, w.local_iso, i.title, cr.title AS channel, w.channel_id,
           i.thumb_small AS thumb, w.kind, w.bucket, w.duration_s, w.est_s
    FROM watches w
    LEFT JOIN items i ON i.item_id = w.video_id
    LEFT JOIN creators cr ON cr.creator_id = w.channel_id
    WHERE w.entry_id = ?`, [entryId]) ?? null;
}

export function overview(db: Db, r: Range, f: Filters) {
  const cur = totals(db, r, f);
  const prev = totals(db, r.previous(), f);
  const keys = ["videos", "unique_videos", "unique_channels", "est_s", "active_days"] as const;
  return {
    range: r.toDict(),
    ...cur,
    change: Object.fromEntries(keys.map((k) => [k, pctChange(cur[k], prev[k])])),
    previous: prev,
    split: split(db, r, f),
    first_watch: edgeWatch(db, r, f, "ASC"),
    last_watch: edgeWatch(db, r, f, "DESC"),
  };
}

/** Most recent watches (not limited to a range), newest first. */
export function recent(db: Db, f: Filters, limit = 20, offset = 0) {
  const [wSql, p] = where(EVER, f);
  return db.tuples(`SELECT w.entry_id FROM watches w WHERE ${wSql} ORDER BY w.start_epoch DESC, w.entry_id DESC LIMIT ? OFFSET ?`,
    [...p, limit, offset]).map(([id]) => watchInfo(db, id as number));
}
