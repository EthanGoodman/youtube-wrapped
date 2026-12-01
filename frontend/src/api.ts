/**
 * The data the pages use, in one place: the response types, and the data layer behind them (data/*):
 *   http.ts     the server, with CSRF and one error shape
 *   stats.ts    stats answers (in this browser on the Worker build, from the Python app otherwise)
 *   apps.ts     the shelf and its year totals
 *   sources.ts  Add an app
 *   session.ts  signing in and out
 */
import { useMeta as useMetaOf } from "./data/stats";
import type { PlatformInfo } from "./platform";

export { BACKEND } from "./data/config";
export { ApiError, appToken, csrfToken, detailText, getJson, sendBody, sendJson, uploadFile } from "./data/http";
export { fetchStats, useStats } from "./data/stats";
export { type HubYear, type PlatformSummary, useHubYears, usePlatforms } from "./data/apps";
export { cancelSourceJob, type DataSource, deleteAllAppData, answerImport, deleteSource, type Job, runSourceStep, setSyncPaused, signInUrl, signOutSource, uploadSource, useSources } from "./data/sources";
export { deleteAccount, logIn, logOut, logOutEverywhere } from "./data/session";
export { HAS_SOCIAL } from "./data/features";

/** What the current app's data covers. */
export const useMeta = () => useMetaOf<Meta>();

// ------------------------------------------------------------------ types

export interface Meta {
  platform: PlatformInfo;
  timezone: string;
  today: string;
  first_date: string | null;
  last_date: string | null;
  years: number[];
  watches: number;
  enriched: boolean;
  has_music: boolean;
  has_search: boolean;
  by_bucket: Partial<Record<"long" | "short" | "music" | "unknown", number>>;
  built_at: string | null;
  tracked_since?: string | null;   // games: hours before this day are estimates
  watchtime: {
    session_gap_minutes: number;
    max_seconds_per_video: number;
    unknown_duration_fallback_seconds: number;
    max_possible_cap_seconds: number;
  };
}

export interface RangeInfo {
  start: string;
  end: string;
  days: number;
  label: string;
}

export interface WatchInfo {
  entry_id: number;
  video_id: string | null;
  local_iso: string;
  title: string | null;
  channel: string | null;
  channel_id: string | null;
  thumb: string | null;
  kind: string;
  bucket: "long" | "short" | "music" | "unknown";
  duration_s: number | null;
  est_s: number;
}

export interface Totals {
  videos: number;
  unique_videos: number;
  unique_channels: number;
  est_s: number;
  max_s: number;
  active_days: number;
  days: number;
  pct_days_active: number;
  avg_videos_per_day: number;
  avg_est_s_per_day: number;
  background_videos: number;
  background_s: number;
  unknown_duration_videos: number;
}

export interface Overview extends Totals {
  range: RangeInfo;
  change: Record<"videos" | "unique_videos" | "unique_channels" | "est_s" | "active_days", number | null>;
  previous: Totals;
  split: Record<"long" | "short" | "music" | "unknown", { videos: number; est_s: number }>;
  first_watch: WatchInfo | null;
  last_watch: WatchInfo | null;
}

export interface RankedItem {
  key: string;
  count: number;
  time_s: number;
  shorts?: number; // how many of `count` were Shorts
  share: number;
  rank: number;
  prev_rank: number | null;
  rank_change: number | null;
  comparable: boolean;
  is_new: boolean;
  title?: string | null;
  // channels
  avatar_url?: string | null;
  subscriber_count?: number | null;
  handle?: string | null;
  first_watched?: string;
  last_watched?: string;
  // videos
  thumb?: string | null;
  duration_s?: number | null;
  channel_id?: string | null;
  channel?: string | null;
  bucket?: "long" | "short" | "music" | "unknown";
  kind?: string;
}

export interface TopResponse {
  range: RangeInfo;
  metric: "count" | "time";
  items: RankedItem[];
}

export interface HourPoint {
  hour: number;
  count: number;
  time_s: number;
}
export interface DayPoint {
  date: string;
  count: number;
  time_s: number;
}
export interface MonthPoint {
  month: string;
  count: number;
  time_s: number;
  long?: number;
  short?: number;
  music?: number;
}
