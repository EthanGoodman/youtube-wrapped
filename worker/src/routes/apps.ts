/**
 * GET /api/apps — the apps this person has history stored for, newest import first:
 *   [{ "app": "youtube", "imported_at": 1795000000.5, "rows": 90514 }]
 */
import { Hono } from "hono";
import { requireUser } from "../middleware";
import type { AppEnv } from "../types";

export const apps = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const { results } = await c.env.DB.prepare(`
      SELECT i.app, i.imported_at, i.rows FROM imports i
      WHERE i.user_id = ?1 AND i.imported_at = (SELECT MAX(imported_at) FROM imports WHERE user_id = ?1 AND app = i.app)
      ORDER BY i.imported_at DESC`).bind(c.var.userId).all<{ app: string; imported_at: number; rows: number }>();
    return c.json(results);
  });
