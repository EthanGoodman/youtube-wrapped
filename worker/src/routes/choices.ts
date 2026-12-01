/**
 * GET /api/choices/key   {"key": hex}
 * The signed-in person's own key for hashing private choices in their browser (which Prime Video devices are
 * theirs), so only keyed hashes are ever stored, never device names. Derived from ACCOUNTS_KEY and the user id:
 * the same person always gets the same key, and it never leaves their session.
 */
import { Hono } from "hono";
import { Keys } from "../accounts/crypto";
import { requireUser } from "../middleware";
import type { AppEnv } from "../types";

export const choices = new Hono<AppEnv>()
  .use(requireUser)
  .get("/key", async (c) => {
    const keys = await Keys.from(c.env.ACCOUNTS_KEY);
    return c.json({ key: await keys.mac(`choices:${c.var.userId}`) });
  });
