/**
 * The shared YouTube catalog in D1: videos, channels and category names, looked up once for everyone
 * and kept for at most 30 days (YouTube API terms). It never records who asked for what.
 */
import type { CatalogLookup, YouTubeChannel, YouTubeVideo } from "../../../shared/src/youtube/catalog";
import {
  ApiError, ApiKeyError, BATCH, CHANNEL_PARTS, channelFromApi, MISSING_CHANNEL, MISSING_VIDEO, PLAYER_PARAMS,
  QuotaExceeded, VIDEO_PARTS, videoFromApi, youtubeGet,
} from "./api";

export const KEEP_SECONDS = 30 * 86400;
const DEFAULT_DAILY_UNITS = 9000; // of YouTube's 10,000 a day, leaving room for mistakes
const IN_CHUNK = 90;              // D1 allows 100 bound parameters per statement

const PACIFIC = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
/** YouTube's quota day (it resets at midnight Pacific). */
export const quotaDay = (now: number): string => PACIFIC.format(now * 1000);

type Kind = "video" | "channel" | "category";
interface Row {
  item_id: string; status: "ok" | "missing"; parent_id: string | null; title: string | null; subtitle: string | null;
  image: string | null; runtime_s: number | null; released: string | null; genres: string; extra: string;
}

function videoToRow(id: string, v: YouTubeVideo): Row {
  return {
    item_id: id, status: v.status, parent_id: v.channel_id, title: v.title, subtitle: v.channel_title, image: v.thumb_small,
    runtime_s: v.duration_s, released: v.published_at?.slice(0, 10) ?? null, genres: JSON.stringify(v.topics),
    extra: JSON.stringify({
      published_at: v.published_at, duration_raw: v.duration_raw, live: v.live, was_live: v.was_live,
      category_id: v.category_id, tags: v.tags, thumb_large: v.thumb_large, view_count: v.view_count,
      like_count: v.like_count, embed_w: v.embed_w, embed_h: v.embed_h,
    }),
  };
}

function rowToVideo(r: Row): YouTubeVideo {
  const x = JSON.parse(r.extra);
  return {
    status: r.status, title: r.title, channel_id: r.parent_id, channel_title: r.subtitle, published_at: x.published_at ?? null,
    duration_raw: x.duration_raw ?? null, duration_s: r.runtime_s, live: x.live ?? null, was_live: x.was_live ?? 0,
    category_id: x.category_id ?? null, tags: x.tags ?? [], topics: JSON.parse(r.genres), thumb_small: r.image,
    thumb_large: x.thumb_large ?? null, view_count: x.view_count ?? null, like_count: x.like_count ?? null,
    embed_w: x.embed_w ?? null, embed_h: x.embed_h ?? null,
  };
}

function channelToRow(id: string, c: YouTubeChannel): Row {
  return {
    item_id: id, status: c.status, parent_id: null, title: c.title, subtitle: c.handle, image: c.avatar_url, runtime_s: null,
    released: c.created_at?.slice(0, 10) ?? null, genres: JSON.stringify(c.topics),
    extra: JSON.stringify({ subscriber_count: c.subscriber_count, video_count: c.video_count, view_count: c.view_count,
      country: c.country, created_at: c.created_at }),
  };
}

function rowToChannel(r: Row): YouTubeChannel {
  const x = JSON.parse(r.extra);
  return {
    status: r.status, title: r.title, handle: r.subtitle, avatar_url: r.image, subscriber_count: x.subscriber_count ?? null,
    video_count: x.video_count ?? null, view_count: x.view_count ?? null, country: x.country ?? null,
    created_at: x.created_at ?? null, topics: JSON.parse(r.genres),
  };
}

async function loadFresh(db: D1Database, kind: Kind, ids: string[], now: number): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    const { results } = await db.prepare(
      `SELECT item_id, status, parent_id, title, subtitle, image, runtime_s, released, genres, extra FROM catalog
       WHERE app = 'youtube' AND kind = ? AND updated_at >= ? AND item_id IN (${chunk.map(() => "?").join(",")})`,
    ).bind(kind, now - KEEP_SECONDS, ...chunk).all<Row>();
    for (const r of results) out.set(r.item_id, r);
  }
  return out;
}

async function save(db: D1Database, kind: Kind, rows: Row[], now: number): Promise<void> {
  if (!rows.length) return;
  await db.batch(rows.map((r) => db.prepare(
    `INSERT OR REPLACE INTO catalog (app, item_id, kind, status, parent_id, title, subtitle, image, runtime_s, released, genres, extra, updated_at)
     VALUES ('youtube', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(r.item_id, kind, r.status, r.parent_id, r.title, r.subtitle, r.image, r.runtime_s, r.released, r.genres, r.extra, now)));
}

/** Spend one API unit if today's budget allows; false once it's used up. */
async function takeUnit(env: Env, now: number): Promise<boolean> {
  const budget = Number(env.YOUTUBE_DAILY_UNITS ?? DEFAULT_DAILY_UNITS);
  const row = await env.DB.prepare(
    `INSERT INTO api_quota (api, day, units) VALUES ('youtube', ?, 1)
     ON CONFLICT (api, day) DO UPDATE SET units = units + 1 WHERE units < ?
     RETURNING units`,
  ).bind(quotaDay(now), budget).first<{ units: number }>();
  return row !== null;
}

/** Look ids up in the catalog, fetching what's missing or expired from YouTube while the budget lasts. */
export async function lookup(env: Env, videoIds: string[], channelIds: string[], now = Date.now() / 1000): Promise<CatalogLookup> {
  const out: CatalogLookup = { videos: {}, channels: {}, categories: {}, pending: { videos: [], channels: [] } };
  let stopped = !env.YOUTUBE_API_KEY;

  async function fetchKind(kind: "video" | "channel", ids: string[], have: Map<string, Row>): Promise<string[]> {
    const todo = ids.filter((id) => !have.has(id));
    const pending: string[] = [];
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      if (stopped || !(await takeUnit(env, now))) {
        stopped = true;
        pending.push(...chunk);
        continue;
      }
      try {
        const data = await youtubeGet(kind === "video" ? "videos" : "channels", {
          part: kind === "video" ? VIDEO_PARTS : CHANNEL_PARTS, id: chunk.join(","), maxResults: String(BATCH),
          ...(kind === "video" ? PLAYER_PARAMS : {}),
        }, env.YOUTUBE_API_KEY!);
        const items: Record<string, unknown>[] = Array.isArray(data.items) ? data.items : [];
        const rows = new Map<string, Row>();
        for (const item of items) {
          const id = String(item.id);
          if (!chunk.includes(id)) continue;
          rows.set(id, kind === "video" ? videoToRow(id, videoFromApi(item)) : channelToRow(id, channelFromApi(item)));
        }
        for (const id of chunk) {
          if (!rows.has(id)) rows.set(id, kind === "video" ? videoToRow(id, MISSING_VIDEO) : channelToRow(id, MISSING_CHANNEL));
        }
        await save(env.DB, kind, [...rows.values()], now);
        for (const [id, r] of rows) have.set(id, r);
      } catch (e) {
        if (!(e instanceof QuotaExceeded || e instanceof ApiKeyError || e instanceof ApiError)) throw e;
        stopped = true;
        pending.push(...chunk);
      }
    }
    return pending;
  }

  if (videoIds.length) {
    const cats = await env.DB.prepare(
      "SELECT item_id, title FROM catalog WHERE app = 'youtube' AND kind = 'category' AND updated_at >= ?",
    ).bind(now - KEEP_SECONDS).all<{ item_id: string; title: string }>();
    if (cats.results.length) {
      for (const c of cats.results) out.categories[c.item_id] = c.title;
    } else if (!stopped && (await takeUnit(env, now))) {
      try {
        const data = await youtubeGet("videoCategories", { part: "snippet", regionCode: "US" }, env.YOUTUBE_API_KEY!);
        const rows: Row[] = (Array.isArray(data.items) ? data.items : []).map((it: { id: string; snippet: { title: string } }) => ({
          item_id: it.id, status: "ok" as const, parent_id: null, title: it.snippet.title, subtitle: null, image: null,
          runtime_s: null, released: null, genres: "[]", extra: "{}",
        }));
        await save(env.DB, "category", rows, now);
        for (const r of rows) out.categories[r.item_id] = r.title!;
      } catch (e) {
        if (!(e instanceof QuotaExceeded || e instanceof ApiKeyError || e instanceof ApiError)) throw e;
        stopped = true;
      }
    }
    const have = await loadFresh(env.DB, "video", videoIds, now);
    out.pending.videos = await fetchKind("video", videoIds, have);
    for (const [id, r] of have) out.videos[id] = rowToVideo(r);
  }
  if (channelIds.length) {
    const have = await loadFresh(env.DB, "channel", channelIds, now);
    out.pending.channels = await fetchKind("channel", channelIds, have);
    for (const [id, r] of have) out.channels[id] = rowToChannel(r);
  }
  return out;
}

/**
 * The daily clean-up (cron): YouTube data older than 30 days (API terms), audit rows older than
 * 90 days (privacy policy), and quota counters older than a week.
 */
export async function dailyCleanup(env: Env, now = Date.now() / 1000): Promise<{ catalog: number; audit: number }> {
  const [catalog, audit] = await env.DB.batch([
    env.DB.prepare("DELETE FROM catalog WHERE app = 'youtube' AND updated_at < ?").bind(now - KEEP_SECONDS),
    env.DB.prepare("DELETE FROM audit WHERE at < ?").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM api_quota WHERE day < ?").bind(quotaDay(now - 7 * 86400)),
  ]);
  return { catalog: catalog!.meta.changes, audit: audit!.meta.changes };
}
