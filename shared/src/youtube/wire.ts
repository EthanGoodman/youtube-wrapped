/**
 * The catalog on the wire (POST /api/catalog/youtube): only what the stats read, short keys, defaults left
 * out, thumbnails rebuilt from the video id when they follow YouTube's standard addresses. About a third of
 * the plain JSON, and it round-trips exactly (encode → decode gives the same values back).
 *
 * Video:   s  "m" when YouTube returned nothing (absent = ok)
 *          t title · ct channel title · p published_at · d duration_s · l live (absent = "none") · wl 1 if was live
 *          c category_id · tg tags · tp topics · vc views · lc likes · ew/eh player embed size
 *          ts small thumbnail, tl large thumbnail: absent = the standard address (mqdefault / maxresdefault);
 *             a bare name like "hqdefault" = that standard size; a full URL; or null for none
 * Channel: s · t title · h handle · a avatar · sc subscribers · vc videos · co country · cr created_at · tp topics
 */
import type { CatalogLookup, YouTubeChannel, YouTubeVideo } from "./catalog";

/** What the browser needs of a video (not its channel id or raw duration text). */
export type CatalogVideo = Omit<YouTubeVideo, "channel_id" | "duration_raw">;
/** What the browser needs of a channel (not its total views). */
export type CatalogChannel = Omit<YouTubeChannel, "view_count">;

export interface WireVideo {
  s?: "m"; t?: string; ct?: string; p?: string; d?: number; l?: string; wl?: 1; c?: string; tg?: string[]; tp?: string[];
  vc?: number; lc?: number; ew?: number; eh?: number; ts?: string | null; tl?: string | null;
}
export interface WireChannel {
  s?: "m"; t?: string; h?: string; a?: string; sc?: number; vc?: number; co?: string; cr?: string; tp?: string[];
}
export interface WireLookup {
  v: 2;
  videos: Record<string, WireVideo>;
  channels: Record<string, WireChannel>;
  categories: Record<string, string>;
  pending: { videos: string[]; channels: string[] };
}

const THUMB = /^https:\/\/i\.ytimg\.com\/vi\/([^/]+)\/([a-z]+default)\.jpg$/;

function encodeThumb(id: string, url: string | null, standard: string): string | null | undefined {
  if (url === null) return null;
  const m = THUMB.exec(url);
  if (m && m[1] === id) return m[2] === standard ? undefined : m[2];
  return url;
}

function decodeThumb(id: string, v: string | null | undefined, standard: string): string | null {
  if (v === null) return null;
  const name = v ?? standard;
  return name.includes("/") ? name : `https://i.ytimg.com/vi/${id}/${name}.jpg`;
}

/** Set `key` only when the value isn't the default. */
function put<T extends object, K extends keyof T>(o: T, key: K, value: T[K] | null | undefined, skip: unknown = null): void {
  if (value !== undefined && value !== null && value !== skip && !(Array.isArray(value) && value.length === 0)) o[key] = value;
}

export function encodeVideo(id: string, v: CatalogVideo): WireVideo {
  if (v.status === "missing") return { s: "m" };
  const w: WireVideo = {};
  put(w, "t", v.title);
  put(w, "ct", v.channel_title);
  put(w, "p", v.published_at);
  put(w, "d", v.duration_s);
  if (v.live !== "none") w.l = v.live ?? undefined;
  if (v.was_live) w.wl = 1;
  put(w, "c", v.category_id);
  put(w, "tg", v.tags);
  put(w, "tp", v.topics);
  put(w, "vc", v.view_count);
  put(w, "lc", v.like_count);
  put(w, "ew", v.embed_w);
  put(w, "eh", v.embed_h);
  const ts = encodeThumb(id, v.thumb_small, "mqdefault");
  const tl = encodeThumb(id, v.thumb_large, "maxresdefault");
  if (ts !== undefined) w.ts = ts;
  if (tl !== undefined) w.tl = tl;
  return w;
}

const MISSING_VIDEO: CatalogVideo = {
  status: "missing", title: null, channel_title: null, published_at: null, duration_s: null, live: null, was_live: 0,
  category_id: null, tags: [], topics: [], thumb_small: null, thumb_large: null, view_count: null, like_count: null,
  embed_w: null, embed_h: null,
};

export function decodeVideo(id: string, w: WireVideo): CatalogVideo {
  if (w.s === "m") return { ...MISSING_VIDEO, tags: [], topics: [] };
  return {
    status: "ok", title: w.t ?? null, channel_title: w.ct ?? null, published_at: w.p ?? null, duration_s: w.d ?? null,
    live: w.l ?? "none", was_live: w.wl ?? 0, category_id: w.c ?? null, tags: w.tg ?? [], topics: w.tp ?? [],
    thumb_small: decodeThumb(id, w.ts, "mqdefault"), thumb_large: decodeThumb(id, w.tl, "maxresdefault"),
    view_count: w.vc ?? null, like_count: w.lc ?? null, embed_w: w.ew ?? null, embed_h: w.eh ?? null,
  };
}

export function encodeChannel(c: CatalogChannel): WireChannel {
  if (c.status === "missing") return { s: "m" };
  const w: WireChannel = {};
  put(w, "t", c.title);
  put(w, "h", c.handle);
  put(w, "a", c.avatar_url);
  put(w, "sc", c.subscriber_count);
  put(w, "vc", c.video_count);
  put(w, "co", c.country);
  put(w, "cr", c.created_at);
  put(w, "tp", c.topics);
  return w;
}

export function decodeChannel(w: WireChannel): CatalogChannel {
  return {
    status: w.s === "m" ? "missing" : "ok", title: w.t ?? null, handle: w.h ?? null, avatar_url: w.a ?? null,
    subscriber_count: w.sc ?? null, video_count: w.vc ?? null, country: w.co ?? null, created_at: w.cr ?? null, topics: w.tp ?? [],
  };
}

export function encodeLookup(l: CatalogLookup): WireLookup {
  return {
    v: 2,
    videos: Object.fromEntries(Object.entries(l.videos).map(([id, v]) => [id, encodeVideo(id, v)])),
    channels: Object.fromEntries(Object.entries(l.channels).map(([id, c]) => [id, encodeChannel(c)])),
    categories: l.categories, pending: l.pending,
  };
}

/** What the browser works with: the catalog's facts, decoded. */
export interface BrowserCatalog {
  videos: Record<string, CatalogVideo>;
  channels: Record<string, CatalogChannel>;
  categories: Record<string, string>;
  pending: { videos: string[]; channels: string[] };
}

export function decodeLookup(w: WireLookup): BrowserCatalog {
  if (w.v !== 2) throw new Error("unexpected catalog format");
  return {
    videos: Object.fromEntries(Object.entries(w.videos).map(([id, v]) => [id, decodeVideo(id, v)])),
    channels: Object.fromEntries(Object.entries(w.channels).map(([id, c]) => [id, decodeChannel(c)])),
    categories: w.categories, pending: w.pending,
  };
}
