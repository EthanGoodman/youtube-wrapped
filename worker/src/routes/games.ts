/**
 * POST /api/catalog/games   {"app": "steam", "ids": [game ids]}  (at most 500 per request)
 * Public facts about games from the shared catalog (filled when libraries are checked): names, genres, art and
 * every achievement's name, description and rarity. Ids only; nothing about who asked.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AchievementDef, GameFacts, GamesCatalog } from "../../../shared/src/games/build";
import { jsonBody, requireUser } from "../middleware";
import type { AppEnv } from "../types";

export const MAX_GAMES = 500;
const Body = z.object({ app: z.enum(["steam"]), ids: z.array(z.string().min(1).max(200)).max(MAX_GAMES) }).strict();

interface Row { item_id: string; kind: string; title: string | null; genres: string; extra: string }

export async function gamesCatalog(db: D1Database, app: string, ids: string[]): Promise<GamesCatalog> {
  const out: GamesCatalog = { games: {}, achievements: {} };
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT item_id, kind, title, genres, extra FROM catalog WHERE app = ? AND kind IN ('game', 'achievements')
      AND item_id IN (${part.map(() => "?").join(",")})`).bind(app, ...part).all<Row>();
    for (const r of results) {
      if (r.kind === "game") {
        const extra = JSON.parse(r.extra || "{}") as Partial<GameFacts>;
        out.games[r.item_id] = { name: r.title ?? r.item_id, genres: JSON.parse(r.genres || "[]") as string[],
          poster: extra.poster ?? null, header: extra.header ?? null, url: extra.url ?? null };
      } else {
        out.achievements[r.item_id] = (JSON.parse(r.extra || "{}") as { achievements?: AchievementDef[] }).achievements ?? [];
      }
    }
  }
  return out;
}

export const gamesRoute = new Hono<AppEnv>()
  .use(requireUser)
  .post("/", async (c) => {
    const body = await jsonBody(c, Body);
    return c.json(await gamesCatalog(c.env.DB, body.app, [...new Set(body.ids)]));
  });
