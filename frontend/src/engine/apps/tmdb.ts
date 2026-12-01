/** TMDB lookups through the server's shared catalog, for the apps built from shows and movies. */
import type { ShowView } from "../../../../shared/src/netflix/build";
import { lookupTmdb, tmdbRequest } from "../../../../shared/src/netflix/lookup";
import type { TmdbLookup, TmdbRequest } from "../../../../shared/src/netflix/tmdb";
import { sendJson } from "../../data/http";
import { num } from "../util";

const postTmdb = (body: TmdbRequest) => sendJson<TmdbLookup>("POST", "/api/catalog/tmdb", body);

/** Everything TMDB knows about these viewings' shows and movies, with progress lines; `pending` is what's left. */
export async function tmdbFor(views: ShowView[], onStep: (line: string) => void): Promise<{ tmdb: TmdbLookup; pending: number }> {
  const req = tmdbRequest(views);
  const total = req.shows.length + req.movies.length + req.unknown.length;
  onStep(`Looking up ${num(req.shows.length)} shows and ${num(req.movies.length + req.unknown.length)} movies`);
  const tmdb = await lookupTmdb(req, postTmdb, {
    onProgress: (done) => {
      if (done === total || done % 100 < 10) onStep(`Looked up ${num(done)} of ${num(total)}`);
    },
  });
  const pending = tmdb.pending.shows.length + tmdb.pending.movies.length + tmdb.pending.unknown.length;
  if (pending) onStep(`${num(pending)} titles couldn't be looked up today; they'll fill in on a later visit`);
  return { tmdb, pending };
}
