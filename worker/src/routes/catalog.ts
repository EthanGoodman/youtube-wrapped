/**
 * POST /api/catalog/youtube   {"videos": [ids], "channels": [ids]}  (at most 500 of each per request)
 * Public facts about those videos and channels. The request carries ids only; nothing is stored about
 * who asked, and the catalog it fills is shared by everyone.
 */
import { YOUTUBE_ID } from "../../../shared/src/youtube/catalog";
import { error, json } from "../http";
import { lookup } from "../youtube/catalog";

export const MAX_IDS = 500;

function ids(v: unknown): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_IDS || !v.every((x) => typeof x === "string" && YOUTUBE_ID.test(x))) return null;
  return [...new Set(v as string[])];
}

export async function catalogRoute(request: Request, env: Env, app: string): Promise<Response> {
  if (app !== "youtube") return error(404, "not_found");
  if (request.method !== "POST") return error(405, "method_not_allowed");
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return error(415, "send_json");
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error(400, "not_json");
  }
  if (typeof body !== "object" || body === null) return error(400, "not_json");
  const videos = ids((body as Record<string, unknown>).videos);
  const channels = ids((body as Record<string, unknown>).channels);
  if (!videos || !channels) return error(400, "bad_ids");
  return json(await lookup(env, videos, channels));
}
