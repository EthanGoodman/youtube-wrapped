/**
 * Looking a Netflix history's titles up on TMDB through the Worker (POST /api/catalog/tmdb), in batches the
 * Worker accepts. Each answer may hand some names back as `pending` (that request's TMDB budget ran out):
 * they're asked again until everything is answered or the server stops making progress.
 */
import { type BatchOptions, type BatchSpec, lookupInBatches } from "../batches";
import type { ShowView } from "./build";
import { UNKNOWN_SHOW } from "./parser";
import { TMDB_BATCH, type TmdbLookup, type TmdbRequest } from "./tmdb";

export type TmdbPost = (body: TmdbRequest) => Promise<TmdbLookup>;

/** Every name to look up in these viewings: one-off titles to settle, shows, and movies (the Python enrich step). */
export function tmdbRequest(views: ShowView[]): TmdbRequest {
  const shows = new Set<string>();
  const movies = new Set<string>();
  const unknown = new Set<string>();
  for (const v of views) {
    if (v.kind === "unknown") unknown.add(v.title);
    else if (v.kind === "movie") movies.add(v.title);
    else if (v.show !== null && v.show !== UNKNOWN_SHOW) shows.add(v.show);
  }
  return { shows: [...shows], movies: [...movies], unknown: [...unknown] };
}

export const emptyLookup = (): TmdbLookup => ({ titles: {}, resolutions: {}, parents: {}, episodes: {}, pending: { shows: [], movies: [], unknown: [] } });

const size = (r: TmdbRequest) => r.shows.length + r.movies.length + r.unknown.length;

/** The request cut into batches the Worker accepts: one-offs first (settling them can add shows and movies). */
export function batches(req: TmdbRequest): TmdbRequest[] {
  const out: TmdbRequest[] = [];
  for (let i = 0; i < req.unknown.length; i += TMDB_BATCH.unknown) out.push({ shows: [], movies: [], unknown: req.unknown.slice(i, i + TMDB_BATCH.unknown) });
  for (let i = 0; i < req.shows.length; i += TMDB_BATCH.shows) out.push({ shows: req.shows.slice(i, i + TMDB_BATCH.shows), movies: [], unknown: [] });
  for (let i = 0; i < req.movies.length; i += TMDB_BATCH.movies) out.push({ shows: [], movies: req.movies.slice(i, i + TMDB_BATCH.movies), unknown: [] });
  return out;
}

export type TmdbLookupOptions = BatchOptions<TmdbLookup>;

const SPEC: BatchSpec<TmdbRequest, TmdbLookup> = {
  split: batches,
  size,
  empty: emptyLookup,
  merge(out, r) {
    Object.assign(out.titles, r.titles);
    Object.assign(out.resolutions, r.resolutions);
    Object.assign(out.parents, r.parents);
    Object.assign(out.episodes, r.episodes);
  },
  pendingOf: (r) => r.pending,
  leave(out, p) {
    out.pending.shows.push(...p.shows);
    out.pending.movies.push(...p.movies);
    out.pending.unknown.push(...p.unknown);
  },
};

/**
 * Everything TMDB knows about these names, merged. A request that fails temporarily is tried again; one that
 * still fails throws. Names the server kept handing back unanswered are left in `pending`.
 */
export function lookupTmdb(req: TmdbRequest, post: TmdbPost, opts: TmdbLookupOptions = {}): Promise<TmdbLookup> {
  return lookupInBatches(req, post, SPEC, opts);
}
