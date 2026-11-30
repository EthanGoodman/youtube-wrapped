/**
 * /api/history — a person's own history files.
 *   PUT    /api/history/<app>   gzip JSON body, replaces that app's file (checked against the schema first)
 *   GET    /api/history/<app>   that app's file, gzip JSON
 *   DELETE /api/history/<app>   that app's file, its import records and its summaries
 *   GET    /api/history         "Download my data": every app, as stored
 */
import { App, HistoryFile } from "../../../shared/src/records";
import { deleteHistory, exportHistory, historyKey, writeHistory } from "../history";
import { error, gunzipCapped, json, TooLarge } from "../http";

/** Compressed upload limit; Cloudflare's own request limit is 100 MB. */
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
/** Unpacked limit: the heaviest real history so far is ~23 MB, and the Worker has 128 MB of memory. */
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

export async function historyRoute(request: Request, env: Env, userId: string, path: string): Promise<Response> {
  if (path === "") {
    return request.method === "GET" ? json(await exportHistory(env.FILES, userId)) : error(405, "method_not_allowed");
  }
  const app = App.safeParse(path);
  if (!app.success) return error(404, "not_found");

  switch (request.method) {
    case "PUT":
      return upload(request, env, userId, app.data);
    case "GET": {
      const object = await env.FILES.get(historyKey(userId, app.data));
      if (!object) return error(404, "not_found");
      return new Response(object.body, {
        headers: { "content-type": "application/gzip", "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }
    case "DELETE": {
      const files = await deleteHistory(env.FILES, userId, app.data);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM imports WHERE user_id = ? AND app = ?").bind(userId, app.data),
        env.DB.prepare("DELETE FROM summaries WHERE user_id = ? AND app = ?").bind(userId, app.data),
      ]);
      return json({ deleted: files });
    }
    default:
      return error(405, "method_not_allowed");
  }
}

async function upload(request: Request, env: Env, userId: string, app: App): Promise<Response> {
  if (request.headers.get("content-type") !== "application/gzip") return error(415, "send_gzip_json");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_UPLOAD_BYTES) return error(413, "too_large");
  const fileHash = request.headers.get("x-file-sha256");
  if (fileHash !== null && !SHA256.test(fileHash)) return error(400, "bad_file_hash");
  if (!request.body) return error(400, "empty");

  let parsed: unknown;
  try {
    parsed = JSON.parse(await gunzipCapped(request.body, MAX_UNPACKED_BYTES));
  } catch (e) {
    return e instanceof TooLarge ? error(413, "too_large") : error(400, "not_gzip_json");
  }
  const file = HistoryFile.safeParse(parsed);
  if (!file.success) return error(422, "does_not_match_schema");
  if (file.data.app !== app) return error(422, "wrong_app");

  const saved = file.data;
  await writeHistory(env.FILES, userId, saved);
  const rows = saved.plays.length + saved.games.length + saved.snapshots.length + saved.achievements.length + saved.events.length;
  await env.DB.prepare(
    "INSERT INTO imports (user_id, app, imported_at, rows, route, file_sha256) VALUES (?, ?, ?, ?, 'export', ?)",
  ).bind(userId, app, Date.now() / 1000, rows, fileHash).run();
  return json({ ok: true, rows });
}

