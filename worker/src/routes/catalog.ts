/**
 * POST /api/catalog/youtube   {"videos": [ids], "channels": [ids]}  (at most 500 of each per request)
 * Public facts about those videos and channels, in the compact wire format (shared/src/youtube/wire.ts). The
 * request carries ids only; nothing is stored about who asked, and the catalog it fills is shared by everyone.
 */
import { Hono } from "hono";
import { z } from "zod";
import { YOUTUBE_ID } from "../../../shared/src/youtube/catalog";
import { encodeLookup } from "../../../shared/src/youtube/wire";
import { notFound } from "../errors";
import { jsonBody, requireUser } from "../middleware";
import type { AppEnv } from "../types";
import { lookup } from "../youtube/catalog";

export const MAX_IDS = 500;
const Ids = z.array(z.string().regex(YOUTUBE_ID)).max(MAX_IDS).default([]);
const LookupBody = z.object({ videos: Ids, channels: Ids });

export const catalog = new Hono<AppEnv>()
  .use(requireUser)
  .post("/:app", async (c) => {
    if (c.req.param("app") !== "youtube") throw notFound();
    const body = await jsonBody(c, LookupBody);
    return c.json(encodeLookup(await lookup(c.env, [...new Set(body.videos)], [...new Set(body.channels)])));
  });
