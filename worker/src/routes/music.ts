/**
 * POST /api/catalog/music   {"albums": [{"id", "track"}], "artists": [names]}
 * Album art, artist photos and genres (see music/lookup.ts). Public names and track ids only; nothing is stored
 * about who asked, and the catalog it fills is shared by everyone. Whatever didn't fit in this request comes back
 * as `pending`, to be asked again.
 */
import { Hono } from "hono";
import { z } from "zod";
import { MUSIC_BATCH, TRACK_ID } from "../../../shared/src/spotify/catalog";
import { ApiError } from "../errors";
import { jsonBody, requireUser } from "../middleware";
import { MusicError, MusicLookups } from "../music/lookup";
import type { AppEnv } from "../types";

const Body = z.object({
  albums: z.array(z.object({ id: z.string().regex(/^album:/).max(1100), track: z.string().regex(TRACK_ID) }).strict()).max(MUSIC_BATCH.albums).default([]),
  artists: z.array(z.string().min(1).max(500)).max(MUSIC_BATCH.artists).default([]),
});

export const music = new Hono<AppEnv>()
  .use(requireUser)
  .post("/", async (c) => {
    const body = await jsonBody(c, Body);
    try {
      return c.json(await new MusicLookups(c.env.DB, c.env.LASTFM_API_KEY, Date.now() / 1000).run(body));
    } catch (e) {
      if (e instanceof MusicError) throw new ApiError(502, "music_lookup_error", "Couldn't look music up right now. Try again later.");
      throw e;
    }
  });
