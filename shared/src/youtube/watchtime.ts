/**
 * Watch time for YouTube (port of backend/ytw/connectors/youtube/watchtime.py). Takeout only records when a
 * video started, so time is an estimate, worked out here when the stats are computed and never stored:
 *   - ads are removed first (they'd break the gaps between real videos)
 *   - delayed logs (~6h after the pre-roll) are moved back to the pre-roll's time
 *   - in a session:       est = min(duration, gap to next video)
 *   - last of a session:  est = min(duration, max_per_video)
 *   - unknown duration:   est = min(gap, fallback)
 *   - everything is capped at max_per_video
 */
import { pyRound } from "../stats/py";

/** The same values as config.toml's [watchtime], [delayed_log], [shorts], [background], [ads] and [tags]. */
export const WATCH_CONFIG = {
  session_gap_s: 30 * 60,
  max_per_video_s: 10800,
  fallback_s: 600,
  max_possible_cap_s: 43200,
  delay_enabled: true,
  delay_offset_s: 21600,
  delay_tolerance_s: 120,
  delay_min_duration_s: 18000,
  shorts_max_s: 180,
  shorts_hints: ["#shorts", "#short"],
  bg_min_duration_s: 3600,
  bg_keywords: ["sleep", "rain", "thunder", "white noise", "brown noise", "black screen", "ambience", "ambient",
    "relaxing", "lofi", "lo-fi", "asmr", "fan noise", "10 hours"],
  bg_channels: [] as string[],
  preroll_window_s: 60,
  tag_min_videos: 2,
  tag_stopwords: ["video", "videos", "youtube", "youtuber", "new", "funny", "vlog", "best", "viral", "trending",
    "shorts", "short", "fyp", "foryou", "for you", "subscribe", "2019", "2020", "2021", "2022", "2023", "2024", "2025", "2026"],
};
export type WatchConfig = typeof WATCH_CONFIG;

const WATCH_KINDS = new Set(["video", "unavailable", "music"]);

/** One entry joined with its catalog data (if any). */
export interface Raw {
  entry_id: number;
  kind: string;
  epoch: number;
  video_id?: string | null;
  channel_id?: string | null;
  channel_name?: string | null;
  title?: string | null;
  duration_s?: number | null;
  live?: string | null;
  was_live?: number;
  embed_w?: number | null;
  embed_h?: number | null;
  tags?: string[];
  category_id?: string | null;
  published_at?: string | null;
}

export interface Watch {
  entry_id: number;
  kind: string;
  video_id: string | null;
  channel_id: string | null;
  start_epoch: number;
  /** The entry whose time `start_epoch` is (the video's own, or its pre-roll ad's for a delayed log). */
  start_entry: number;
  duration_s: number | null;
  est_s: number;
  est_method: string;
  max_s: number | null;
  gap_next_s: number | null;
  session_id: number;
  bucket: string;
  short_basis: string | null;
  is_background: number;
  is_live: number;
  delayed_fix: number;
  category_id: string | null;
  published_epoch: number | null;
}

/** How the video was judged a Short ('shape' | 'hint' | 'duration'), or null. */
export function isShort(r: Raw, c: WatchConfig): string | null {
  if (r.kind !== "video" || !r.duration_s || r.duration_s > c.shorts_max_s) return null;
  if (r.embed_w && r.embed_h && r.embed_w > 0 && r.embed_h > 0) return r.embed_w <= r.embed_h ? "shape" : null;
  const title = (r.title ?? "").toLowerCase();
  if (c.shorts_hints.some((h) => title.includes(h))) return "hint";
  return r.duration_s <= 60 ? "duration" : null;
}

export function isBackground(r: Raw, c: WatchConfig, delayed: boolean): boolean {
  if (delayed) return true;
  if ((r.channel_id && c.bg_channels.includes(r.channel_id)) || (r.channel_name && c.bg_channels.includes(r.channel_name))) return true;
  const longEnough = (r.duration_s ?? 0) >= c.bg_min_duration_s || r.live === "live" || r.live === "upcoming";
  if (!longEnough) return false;
  const text = [(r.title ?? "").toLowerCase(), ...(r.tags ?? []).map((t) => t.toLowerCase())].join(" ");
  return c.bg_keywords.some((k) => text.includes(k));
}

/** datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp(), or null. */
export function isoEpoch(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(iso);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, tz] = m;
  let ms = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +(s ?? 0));
  if (Number.isNaN(ms)) return null;
  let secs = ms / 1000 + (frac ? +frac.padEnd(6, "0") / 1e6 : 0);
  if (tz && tz !== "Z") {
    const sign = tz[0] === "-" ? -1 : 1;
    secs -= sign * (+tz.slice(1, 3) * 3600 + +tz.slice(4, 6) * 60);
  }
  ms = secs;
  return ms;
}

/** rows: ads and watch entries, sorted by (epoch, entry id). Returns one watch per real watch. */
export function compute(rows: Raw[], c: WatchConfig = WATCH_CONFIG): Watch[] {
  // 1. drop ads, but remember the last ad before each watch (no watch in between)
  const watches: [Raw, Raw | null][] = [];
  let lastAd: Raw | null = null;
  for (const r of rows) {
    if (r.kind === "ad") lastAd = r;
    else if (WATCH_KINDS.has(r.kind)) {
      watches.push([r, lastAd]);
      lastAd = null;
    }
  }

  // 2. resolve duration and start time
  const items = watches.map(([r, ad]) => {
    const live = r.live === "live" || r.live === "upcoming" || Boolean(r.was_live && !r.duration_s);
    const dur = r.duration_s && r.duration_s > 0 && !live ? r.duration_s : null;
    let start = r.epoch;
    let startEntry = r.entry_id;
    let delayed = false;
    if (c.delay_enabled && ad !== null && Math.abs(r.epoch - ad.epoch - c.delay_offset_s) <= c.delay_tolerance_s
      && (dur === null || dur >= c.delay_min_duration_s)) {
      start = ad.epoch;
      startEntry = ad.entry_id;
      delayed = true;
    }
    return { r, dur, start, startEntry, delayed, live: live || Boolean(r.was_live) };
  });
  items.sort((a, b) => a.start - b.start || a.r.entry_id - b.r.entry_id);

  // 3. gaps, sessions, estimates
  const out: Watch[] = [];
  let session = 0;
  let prevGap: number | null = null;
  items.forEach(({ r, dur, start, startEntry, delayed, live }, i) => {
    const gap = i + 1 < items.length ? items[i + 1]!.start - start : null;
    if (prevGap === null || prevGap > c.session_gap_s) session += 1;
    const inSession = gap !== null && gap <= c.session_gap_s;
    let est: number;
    let method: string;
    if (dur === null) {
      est = inSession ? Math.min(gap!, c.fallback_s) : c.fallback_s;
      method = "fallback";
    } else if (inSession) {
      [est, method] = dur <= gap! ? [dur, "full"] : [gap!, "gap"];
    } else {
      [est, method] = [dur, "full"];
    }
    if (est > c.max_per_video_s) [est, method] = [c.max_per_video_s, "cap"];
    const short = isShort(r, c);
    out.push({
      entry_id: r.entry_id, kind: r.kind, video_id: r.video_id ?? null, channel_id: r.channel_id ?? null,
      start_epoch: start, start_entry: startEntry, duration_s: dur, est_s: pyRound(est), est_method: method,
      max_s: dur ? Math.min(dur, c.max_possible_cap_s) : null,
      gap_next_s: gap, session_id: session,
      bucket: r.kind === "music" ? "music" : r.kind === "unavailable" ? "unknown" : short ? "short" : "long",
      short_basis: short, is_background: isBackground(r, c, delayed) ? 1 : 0,
      is_live: live ? 1 : 0, delayed_fix: delayed ? 1 : 0, category_id: r.category_id ?? null,
      published_epoch: isoEpoch(r.published_at),
    });
    prevGap = gap;
  });
  return out;
}

/**
 * Link ads to the video they played before: an ad is a pre-roll for the next watch entry if it is at most
 * `window` seconds before it and no other watch entry lies between them. rows sorted by (epoch, id).
 */
export function findPrerolls(rows: { id: number; kind: string; epoch: number }[], window: number): Map<number, number> {
  const links = new Map<number, number>();
  let pending: { id: number; epoch: number }[] = [];
  for (const r of rows) {
    if (r.kind === "ad") pending.push(r);
    else if (WATCH_KINDS.has(r.kind)) {
      for (const ad of pending) if (r.epoch - ad.epoch >= 0 && r.epoch - ad.epoch <= window) links.set(ad.id, r.id);
      pending = [];
    }
  }
  return links;
}
