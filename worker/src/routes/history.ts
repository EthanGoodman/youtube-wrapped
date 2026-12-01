/**
 * /api/history — a person's own history files.
 *   PUT    /api/history/:app   gzip JSON body, replaces that app's file (checked against the schema first)
 *   GET    /api/history/:app   that app's file, gzip JSON
 *   DELETE /api/history/:app   that app's file, its import records and its summaries
 *   GET    /api/history        "Download my data": every app, as stored
 *   DELETE /api/history        every app's file, imports and summaries ("Delete all app data"; the account stays)
 */
import { Hono } from "hono";
import { App, HistoryFile } from "../../../shared/src/records";
import { ApiError, badRequest, notFound } from "../errors";
import { deleteHistory, exportHistory, historyKey, writeHistory } from "../history";
import { gunzipCapped, TooLarge } from "../http";
import { requireUser } from "../middleware";
import type { AppEnv } from "../types";

/** Compressed upload limit; Cloudflare's own request limit is 100 MB. */
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
/** Unpacked limit: the heaviest real history so far is ~23 MB, and the Worker has 128 MB of memory. */
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const tooLarge = () => new ApiError(413, "too_large", "This history is too big to save.");

function appParam(value: string): App {
  const app = App.safeParse(value);
  if (!app.success) throw notFound();
  return app.data;
}

export const history = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => c.json(await exportHistory(c.env.FILES, c.var.userId)))
  .delete("/", async (c) => {
    const files = await deleteHistory(c.env.FILES, c.var.userId);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM imports WHERE user_id = ?").bind(c.var.userId),
      c.env.DB.prepare("DELETE FROM summaries WHERE user_id = ?").bind(c.var.userId),
    ]);
    return c.json({ deleted: files });
  })
  .get("/:app", async (c) => {
    const object = await c.env.FILES.get(historyKey(c.var.userId, appParam(c.req.param("app"))));
    if (!object) throw notFound();
    return c.body(object.body, 200, { "content-type": "application/gzip" });
  })
  .put("/:app", async (c) => {
    const app = appParam(c.req.param("app"));
    if (c.req.header("content-type") !== "application/gzip") {
      throw new ApiError(415, "send_gzip_json", "Send the history as gzip-compressed JSON.");
    }
    if (Number(c.req.header("content-length") ?? "0") > MAX_UPLOAD_BYTES) throw tooLarge();
    const fileHash = c.req.header("x-file-sha256") ?? null;
    if (fileHash !== null && !SHA256.test(fileHash)) throw badRequest("bad_file_hash", "The file hash isn't a SHA-256.");
    const body = c.req.raw.body;
    if (!body) throw badRequest("empty", "Nothing was sent.");

    let parsed: unknown;
    try {
      parsed = JSON.parse(await gunzipCapped(body, MAX_UNPACKED_BYTES));
    } catch (e) {
      if (e instanceof TooLarge) throw tooLarge();
      throw badRequest("not_gzip_json", "That isn't gzip-compressed JSON.");
    }
    const file = HistoryFile.safeParse(parsed);
    if (!file.success) throw new ApiError(422, "does_not_match_schema", "That history file isn't in the expected format.");
    if (file.data.app !== app) throw new ApiError(422, "wrong_app", "That history file is for another app.");

    const saved = file.data;
    await writeHistory(c.env.FILES, c.var.userId, saved);
    const rows = saved.plays.length + saved.games.length + saved.snapshots.length + saved.achievements.length + saved.events.length;
    await c.env.DB.prepare(
      "INSERT INTO imports (user_id, app, imported_at, rows, route, file_sha256) VALUES (?, ?, ?, ?, 'export', ?)",
    ).bind(c.var.userId, app, Date.now() / 1000, rows, fileHash).run();
    return c.json({ ok: true, rows });
  })
  .delete("/:app", async (c) => {
    const app = appParam(c.req.param("app"));
    const files = await deleteHistory(c.env.FILES, c.var.userId, app);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM imports WHERE user_id = ? AND app = ?").bind(c.var.userId, app),
      c.env.DB.prepare("DELETE FROM summaries WHERE user_id = ? AND app = ?").bind(c.var.userId, app),
    ]);
    return c.json({ deleted: files });
  });
