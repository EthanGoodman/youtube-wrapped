/**
 * Netflix in the browser: one or more history files (the full export's .zip, or quick-download CSVs) into the
 * stored history, with one profile picked when the export has several; stats built with TMDB's facts about
 * each show and movie, looked up through the server's shared catalog.
 */
import PERSONALITIES from "../../../../shared/src/generated/personalities-netflix.json";
import { buildNetflix } from "../../../../shared/src/netflix/build";
import { historyFile, readNetflixFiles } from "../../../../shared/src/netflix/importer";
import { lookupTmdb, tmdbRequest } from "../../../../shared/src/netflix/lookup";
import { NetflixFileError, parseFiles, profilesIn } from "../../../../shared/src/netflix/parser";
import type { TmdbLookup, TmdbRequest } from "../../../../shared/src/netflix/tmdb";
import { cmpStr } from "../../../../shared/src/stats/py";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import { KEEP_MS } from "../../../../shared/src/youtube/catalog-cache";
import { ZipRejected } from "../../../../shared/src/zip";
import { sendJson } from "../../data/http";
import { num, sha256 } from "../util";
import type { EngineApp } from "./types";

const postTmdb = (body: TmdbRequest) => sendJson<TmdbLookup>("POST", "/api/catalog/tmdb", body);

/** Netflix's own file errors read as plain advice; anything else is ours. */
function readable(e: unknown): never {
  if (e instanceof NetflixFileError) throw new ZipRejected(e.message);
  throw e;
}

export const netflix: EngineApp = {
  personalities: PERSONALITIES as Personalities,

  async build(SQL, history, { timeZone, onStep }) {
    const req = tmdbRequest(history);
    const total = req.shows.length + req.movies.length + req.unknown.length;
    onStep(`Looking up ${num(req.shows.length)} shows and ${num(req.movies.length + req.unknown.length)} movies`);
    const tmdb = await lookupTmdb(req, postTmdb, {
      onProgress: (done) => {
        if (done === total || done % 100 < 10) onStep(`Looked up ${num(done)} of ${num(total)}`);
      },
    });
    onStep("Working out your stats");
    const db = buildNetflix(SQL, history, tmdb, { timeZone });
    const pending = tmdb.pending.shows.length + tmdb.pending.movies.length + tmdb.pending.unknown.length;
    if (pending) onStep(`${num(pending)} titles couldn't be looked up today; they'll fill in on a later visit`);
    // TMDB's facts are kept 30 days in the shared catalog: rebuild after that to pick up new episodes
    return { db, validUntil: pending ? null : Date.now() + KEEP_MS };
  },

  async read(files, { timeZone, step, ask }) {
    step(files.length === 1 ? `Reading ${files[0]!.name}` : `Reading ${files.length} files`);
    const texts = await readNetflixFiles(files);
    let profile: string | null = null;
    try {
      const profiles = [...new Set(texts.flatMap(profilesIn))].sort(cmpStr);
      if (profiles.length > 1) {
        // the full export covers every profile on the account; only the chosen one's viewing is kept
        profile = await ask({ kind: "profile", prompt: "This export has several profiles. Which one is yours?", options: profiles });
        if (!profiles.includes(profile)) throw new ZipRejected("Pick one of the profiles in this export.");
        step(`Keeping ${profile}'s viewing`);
      }
      const parsed = parseFiles(texts, timeZone, profile);
      const real = parsed.views.filter((v) => !v.supplemental);
      if (!real.length) throw new ZipRejected("No viewing in this file. Is it the right one?");
      const extras = parsed.views.length - real.length;
      step(`Found ${num(real.length)} viewings` + (extras ? ` (${num(extras)} ${extras === 1 ? "trailer or preview" : "trailers and previews"} left out)` : "")
        + (parsed.duplicates ? `; ${num(parsed.duplicates)} were in more than one file` : ""));
      const hashes = await Promise.all(texts.map((t) => sha256(new TextEncoder().encode(t))));
      // one file: its own hash; several: a hash of their hashes, in a fixed order
      const sourceSha = hashes.length === 1 ? hashes[0]! : await sha256(new TextEncoder().encode([...hashes].sort().join("\n")));
      return { history: await historyFile(parsed.views), sourceSha };
    } catch (e) {
      return readable(e);
    }
  },
};
