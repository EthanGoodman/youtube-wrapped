/** Everything the YouTube Wrapped story needs for one year, plus the viewer personality (port of wrapped.py). */
import { type Db, num } from "./db";
import { Filters, Range, StatsError, timeExpr, where } from "./common";
import * as evolution from "./evolution";
import * as overview from "./overview";
import * as patterns from "./patterns";
import * as records from "./records";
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
