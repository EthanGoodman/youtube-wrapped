/**
 * Looking a Netflix history's titles up on TMDB through the Worker (POST /api/catalog/tmdb), in batches the
 * Worker accepts. Each answer may hand some names back as `pending` (that request's TMDB budget ran out):
 * they're asked again until everything is answered or the server stops making progress.
 */
import type { HistoryFile } from "../records";
import { type RetryOptions, withRetry } from "../retry";
import { viewsOf } from "./build";
import { UNKNOWN_SHOW } from "./parser";
import { TMDB_BATCH, type TmdbLookup, type TmdbRequest } from "./tmdb";

export type TmdbPost = (body: TmdbRequest) => Promise<TmdbLookup>;

/** Every name to look up: one-off titles to settle, shows, and movies (as the Python app's enrich step). */
export function tmdbRequest(history: HistoryFile): TmdbRequest {
  const shows = new Set<string>();
  const movies = new Set<string>();
  const unknown = new Set<string>();
  for (const v of viewsOf(history)) {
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

export interface TmdbLookupOptions extends Pick<RetryOptions, "attempts" | "sleep"> {
  onProgress?: (done: number, total: number) => void;
  parallel?: number;
  /** Rounds in a row where a batch came back with nothing answered before it's left pending. */
  stalls?: number;
}

/**
 * Everything TMDB knows about these names, merged. A request that fails temporarily is tried again; one that
 * still fails throws. Names the server kept handing back unanswered are left in `pending`.
 */
export async function lookupTmdb(req: TmdbRequest, post: TmdbPost, opts: TmdbLookupOptions = {}): Promise<TmdbLookup> {
  const { onProgress = () => {}, parallel = 3, stalls = 3, attempts, sleep } = opts;
  const out = emptyLookup();
  const queue = batches(req).map((b) => ({ b, stalled: 0 }));
  const total = size(req);
  let done = 0;
  let failed: unknown = null;

  const worker = async () => {
    while (queue.length && !failed) {
      const { b, stalled } = queue.shift()!;
      let r: TmdbLookup;
      try {
        r = await withRetry(() => post(b), { attempts, sleep, stop: () => failed !== null });
      } catch (e) {
        failed ??= e;
        return;
      }
      Object.assign(out.titles, r.titles);
      Object.assign(out.resolutions, r.resolutions);
      Object.assign(out.parents, r.parents);
      Object.assign(out.episodes, r.episodes);
      const left = size(r.pending);
      done += size(b) - left;
      onProgress(done, total);
      if (!left) continue;
      if (left < size(b)) queue.push({ b: r.pending, stalled: 0 });
      else if (stalled + 1 < stalls) queue.push({ b: r.pending, stalled: stalled + 1 });
      else {
        out.pending.shows.push(...r.pending.shows);
        out.pending.movies.push(...r.pending.movies);
        out.pending.unknown.push(...r.pending.unknown);
      }
    }
  };
  // workers stop when the queue is momentarily empty while others still hold a batch that may come back
  // pending; loop until nothing is left
  while (queue.length && !failed) {
    await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
  }
  if (failed) throw failed;
  return out;
}
