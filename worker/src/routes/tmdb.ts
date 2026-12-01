/**
 * POST /api/catalog/tmdb   {"shows": [names], "movies": [titles], "unknown": [one-off titles]}
 * TMDB matches for Netflix (and later Prime Video) titles: shows with every episode, movies, one-off titles
 * settled as a movie or an episode, arc names joined to their show. Names only; nothing is stored about who
 * asked, and the catalog it fills is shared by everyone. A request does at most a fixed number of TMDB calls;
 * whatever didn't fit comes back as `pending`, to be asked again.
 */
import { Hono } from "hono";
import { z } from "zod";
import { queryKey, type Resolution, TMDB_BATCH, type TmdbLookup } from "../../../shared/src/netflix/tmdb";
import { ApiError } from "../errors";
import { jsonBody, requireUser } from "../middleware";
import { Matcher, OutOfBudget, TmdbError } from "../tmdb/matcher";
import type { AppEnv } from "../types";

const Name = z.string().min(1).max(500);
const Body = z.object({
  shows: z.array(Name).max(TMDB_BATCH.shows).default([]),
  movies: z.array(Name).max(TMDB_BATCH.movies).default([]),
  unknown: z.array(Name).max(TMDB_BATCH.unknown).default([]),
});

export async function tmdbLookup(env: Env, req: z.infer<typeof Body>, now = Date.now() / 1000, budget?: number): Promise<TmdbLookup> {
  if (!env.TMDB_TOKEN) throw new ApiError(503, "tmdb_off", "Title lookups aren't set up on this server.");
  const m = new Matcher(env.DB, env.TMDB_TOKEN, now, budget);
  const out: TmdbLookup = { titles: {}, resolutions: {}, parents: {}, episodes: {}, pending: { shows: [], movies: [], unknown: [] } };
  const shows = [...new Set(req.shows)];
  const movies = [...new Set(req.movies)];
  let stopped = false;
  // the same order as the Python app: settle one-offs (they may add shows or movies), then shows, then movies
  for (const title of new Set(req.unknown)) {
    if (stopped) { out.pending.unknown.push(title); continue; }
    try {
      const r: Resolution = await m.resolve(title);
      out.resolutions[title] = r;
      if (r.kind === "episode" && r.show && !shows.includes(r.show)) shows.push(r.show);
      if (r.kind === "movie" && !movies.includes(title)) movies.push(title);
    } catch (e) {
      if (!(e instanceof OutOfBudget)) throw e;
      stopped = true;
      out.pending.unknown.push(title);
    }
  }
  for (const show of shows) {
    if (stopped) { out.pending.shows.push(show); continue; }
    try {
      const row = await m.match("tv", show);
      const parent = await m.parentOf(show, row);
      if (parent) out.parents[show] = parent;
      else if (row) await m.ensureEpisodes(show, row);
    } catch (e) {
      if (!(e instanceof OutOfBudget)) throw e;
      stopped = true;
      out.pending.shows.push(show);
    }
  }
  for (const movie of movies) {
    if (stopped) { out.pending.movies.push(movie); continue; }
    try {
      await m.match("movie", movie);
    } catch (e) {
      if (!(e instanceof OutOfBudget)) throw e;
      stopped = true;
      out.pending.movies.push(movie);
    }
  }
  for (const [key, t] of m.titles) out.titles[key] = t;
  for (const [id, eps] of m.episodes) out.episodes[String(id)] = eps;
  // a show whose arc parent was found still reports its own (non-)match, as the Python app keeps it
  for (const show of Object.keys(out.parents)) out.titles[queryKey("tv", show)] ??= m.titles.get(queryKey("tv", show)) ?? null;
  return out;
}

export const tmdb = new Hono<AppEnv>()
  .use(requireUser)
  .post("/", async (c) => {
    const body = await jsonBody(c, Body);
    try {
      return c.json(await tmdbLookup(c.env, body));
    } catch (e) {
      if (e instanceof TmdbError) throw new ApiError(502, "tmdb_error", "Couldn't look titles up on TMDB right now. Try again in a minute.");
      throw e;
    }
  });
