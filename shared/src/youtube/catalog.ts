/**
 * Public facts about YouTube videos, channels and categories, as the Worker returns them from the shared
 * catalog (filled from the YouTube Data API, kept at most 30 days). Nothing here is about a person.
 */
import type { Label } from "../records";

export interface YouTubeVideo {
  status: "ok" | "missing";
  title: string | null;
  channel_id: string | null;
  channel_title: string | null;
  published_at: string | null;
  duration_raw: string | null;
  duration_s: number | null;
  live: string | null;            // snippet.liveBroadcastContent: none | live | upcoming
  was_live: number;               // 1 if it has liveStreamingDetails
  category_id: string | null;
  tags: string[];
  topics: string[];
  thumb_small: string | null;
  thumb_large: string | null;
  view_count: number | null;
  like_count: number | null;
  embed_w: number | null;
  embed_h: number | null;
}

export interface YouTubeChannel {
  status: "ok" | "missing";
  title: string | null;
  handle: string | null;
  avatar_url: string | null;
  subscriber_count: number | null;
  video_count: number | null;
  view_count: number | null;
  country: string | null;         // the channel's own public country, not the viewer's
  created_at: string | null;
  topics: string[];
}

export interface CatalogLookup {
  videos: Record<string, YouTubeVideo>;
  channels: Record<string, YouTubeChannel>;
  categories: Record<string, string>;
  /** Ids not looked up yet (daily API budget reached, or the API was unreachable): ask again later. */
  pending: { videos: string[]; channels: string[] };
}

/** Ids the YouTube API accepts. */
export const YOUTUBE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Keep the export's own words only where the catalog can't supply them: a title for videos the API
 * returned nothing for, a channel name for channels it returned nothing for. The channel id stays,
 * because each watch counts toward the channel the export recorded. Items not looked up yet keep
 * everything, so nothing is lost before the lookup finishes.
 */
export function trimLabels(
  labels: Record<string, Label>,
  videos: Record<string, Pick<YouTubeVideo, "status">>,
  channels: Record<string, Pick<YouTubeChannel, "status">>,
): Record<string, Label> {
  const out: Record<string, Label> = {};
  for (const [id, label] of Object.entries(labels)) {
    const title = videos[id]?.status === "ok" ? null : label.title;
    const creator = label.creator_id && channels[label.creator_id]?.status === "ok" ? null : label.creator;
    if (title === null && creator === null && label.creator_id === null) continue;
    out[id] = { title, creator_id: label.creator_id, creator };
  }
  return out;
}
