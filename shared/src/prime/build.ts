/**
 * Prime Video's stats: the stored playbacks read back into shows and movies, then the same show build as
 * Netflix (the Python app's prime_video connector reuses netflix ingest build() with its own search link).
 */
import type { SqlJsStatic } from "sql.js";
import { buildShows, type NetflixBuildOptions, type ShowView, type TmdbCatalog } from "../netflix/build";
import type { HistoryFile } from "../records";
import type { Db } from "../stats/db";
import { cleanTitle, SEARCH_URL, splitExportTitle } from "./parser";

/**
 * The viewings in a Prime Video history file. A label with a show is an episode of it (as the import read the
 * title with the whole account's titles in view); the season and episode come from the title itself.
 */
export function primeViews(history: HistoryFile): ShowView[] {
  let day: string | null = null;
  let pos = 0;
  return history.plays.map((p, i) => {
    const label = history.labels[p.item_id];
    const raw = label?.title ?? "";
    const show = label?.creator ?? null;
    const [kind, , season, episode] = splitExportTitle(raw, () => show !== null);
    const isEpisode = show !== null && kind === "episode";
    pos = p.day === day ? pos + 1 : 1;
    day = p.day;
    return {
      id: i + 1, title: isEpisode ? raw : cleanTitle(raw), show: isEpisode ? show : null, season: isEpisode ? season : null,
      episode: isEpisode ? episode : null, kind: isEpisode ? "episode" : "movie", local_date: p.day, started_at: p.started_at,
      tz_offset_min: p.tz_offset_min, duration_s: p.duration_s, order: pos, number: null,
    };
  });
}

export function buildPrime(SQL: SqlJsStatic, history: HistoryFile, tmdb: TmdbCatalog, opts: NetflixBuildOptions): Db {
  if (history.app !== "prime_video") throw new Error("not a Prime Video history file");
  return buildShows(SQL, primeViews(history), tmdb, { searchUrl: SEARCH_URL, ...opts });
}
