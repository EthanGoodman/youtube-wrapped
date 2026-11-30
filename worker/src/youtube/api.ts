/**
 * YouTube Data API v3 with the site's key (a Worker secret, never sent to browsers). A port of
 * backend/ytw/connectors/youtube/enrich.py: same parts, same field mapping, same error handling.
 * Only public video/channel ids are ever sent; nothing about who watched them.
 */
import { cleanText } from "../../../shared/src/youtube/takeout";
import type { YouTubeChannel, YouTubeVideo } from "../../../shared/src/youtube/catalog";

const API_BASE = "https://www.googleapis.com/youtube/v3/";
export const VIDEO_PARTS = "snippet,contentDetails,statistics,topicDetails,liveStreamingDetails,player";
export const CHANNEL_PARTS = "snippet,statistics,topicDetails";
/** Makes the API report the video's real aspect ratio (how Shorts are told apart). */
export const PLAYER_PARAMS = { maxHeight: "1000" };
export const BATCH = 50;

export class QuotaExceeded extends Error {}
export class ApiKeyError extends Error {}
export class ApiError extends Error {}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function youtubeGet(endpoint: string, params: Record<string, string>, key: string): Promise<Json> {
  const url = new URL(API_BASE + endpoint);
  for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" } });
  } catch {
    throw new ApiError("network");
  }
  let body: Json = {};
  try {
    body = (await res.json()) as Json;
  } catch {
    /* empty or not JSON */
  }
  if (res.ok) return body;
  const err = body && typeof body.error === "object" && body.error ? body.error : {};
  const reasons = new Set<string>((Array.isArray(err.errors) ? err.errors : []).map((x: Json) => x?.reason));
  const msg: string = typeof err.message === "string" ? err.message : `HTTP ${res.status}`;
  if (["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].some((r) => reasons.has(r))) throw new QuotaExceeded(msg);
  if ((res.status === 400 || res.status === 403) &&
    (["keyInvalid", "accessNotConfigured", "forbidden", "ipRefererBlocked", "keyExpired"].some((r) => reasons.has(r)) ||
      msg.includes("API key"))) {
    throw new ApiKeyError(msg);
  }
  throw new ApiError(`HTTP ${res.status}`);
}

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/** ISO 8601 duration → seconds. null for missing/unreadable; 0 for P0D (an ongoing live stream). */
export function parseDuration(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = DURATION.exec(iso);
  if (!m || iso === "P" || iso === "PT") return null;
  const [w, d, h, mi, s] = m.slice(1).map((v) => (v ? parseFloat(v) : 0)) as number[];
  return Math.trunc(w! * 604800 + d! * 86400 + h! * 3600 + mi! * 60 + s!);
}

/** "https://en.wikipedia.org/wiki/Action_game" → "Action game" */
export function topicName(url: string): string {
  const last = url.split("/").pop() ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    /* keep it as is, like Python's unquote */
  }
  return name.replace(/_/g, " ");
}

function bestThumb(thumbs: Json | undefined, order: string[]): string | null {
  for (const k of order) if (thumbs?.[k]?.url) return thumbs[k].url as string;
  return null;
}

function int(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) return parseInt(v, 10);
  return null;
}

const topics = (td: Json | undefined): string[] =>
  [...new Set<string>((Array.isArray(td?.topicCategories) ? td!.topicCategories : []).map(topicName))].sort();

export function videoFromApi(item: Json): YouTubeVideo {
  const sn: Json = item.snippet ?? {};
  const cd: Json = item.contentDetails ?? {};
  const st: Json = item.statistics ?? {};
  const player: Json = item.player ?? {};
  const thumbs = sn.thumbnails;
  return {
    status: "ok",
    title: cleanText(sn.title ?? null),
    channel_id: sn.channelId ?? null,
    channel_title: cleanText(sn.channelTitle ?? null),
    published_at: sn.publishedAt ?? null,
    duration_raw: cd.duration ?? null,
    duration_s: parseDuration(cd.duration),
    live: sn.liveBroadcastContent ?? null,
    was_live: "liveStreamingDetails" in item ? 1 : 0,
    category_id: sn.categoryId ?? null,
    tags: Array.isArray(sn.tags) ? sn.tags : [],
    topics: topics(item.topicDetails),
    thumb_small: bestThumb(thumbs, ["medium", "high", "default"]),
    thumb_large: bestThumb(thumbs, ["maxres", "standard", "high", "medium", "default"]),
    view_count: int(st.viewCount),
    like_count: int(st.likeCount),
    embed_w: int(player.embedWidth),
    embed_h: int(player.embedHeight),
  };
}

export function channelFromApi(item: Json): YouTubeChannel {
  const sn: Json = item.snippet ?? {};
  const st: Json = item.statistics ?? {};
  return {
    status: "ok",
    title: cleanText(sn.title ?? null),
    handle: sn.customUrl ?? null,
    avatar_url: bestThumb(sn.thumbnails, ["medium", "high", "default"]),
    subscriber_count: st.hiddenSubscriberCount ? null : int(st.subscriberCount),
    video_count: int(st.videoCount),
    view_count: int(st.viewCount),
    country: sn.country ?? null,
    created_at: sn.publishedAt ?? null,
    topics: topics(item.topicDetails),
  };
}

export const MISSING_VIDEO: YouTubeVideo = {
  status: "missing", title: null, channel_id: null, channel_title: null, published_at: null, duration_raw: null,
  duration_s: null, live: null, was_live: 0, category_id: null, tags: [], topics: [], thumb_small: null,
  thumb_large: null, view_count: null, like_count: null, embed_w: null, embed_h: null,
};

export const MISSING_CHANNEL: YouTubeChannel = {
  status: "missing", title: null, handle: null, avatar_url: null, subscriber_count: null, video_count: null,
  view_count: null, country: null, created_at: null, topics: [],
};
