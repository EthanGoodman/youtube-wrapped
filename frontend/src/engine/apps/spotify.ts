/**
 * Spotify in the browser: the streaming history (the .zip, or its .json files) into the stored history; stats
 * built with album art, artist photos and genres looked up through the server's shared catalog. This browser
 * keeps what it already looked up, so only new albums and artists are asked about. A big library's most-listened
 * albums and artists are looked up before the stats are built; the rest fill in afterwards.
 */
import PERSONALITIES from "../../../../shared/src/generated/personalities-spotify.json";
import { buildSpotify, musicWants } from "../../../../shared/src/spotify/build";
import type { MusicLookup, MusicRequest } from "../../../../shared/src/spotify/catalog";
import { historyFile, readSpotifyFiles } from "../../../../shared/src/spotify/importer";
import { KEEP_MS, lookupMusic, merge, missing, prune, type StoredMusic, top, view } from "../../../../shared/src/spotify/lookup";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import { sendJson } from "../../data/http";
import { catalogGet, catalogPut } from "../cache";
import { num, sha256 } from "../util";
import type { EngineApp } from "./types";

/** Albums and artists looked up before the stats are built (enough for every list the pages show). */
const QUICK = 300;
/** …plus the most listened of the past year (this year's pages come first). */
const QUICK_RECENT = 150;
/** How long a build missing some pictures is kept before it's rebuilt with what was found since. */
const PARTIAL_KEEP_MS = 10 * 60_000;
const postMusic = (body: MusicRequest) => sendJson<MusicLookup>("POST", "/api/catalog/music", body);
/** What each person's library wants looked up, for the background pass after a build. */
const wanted = new Map<string, MusicRequest>();

const load = async (key: string) => prune(await catalogGet<StoredMusic>(key), Date.now());

/** Look `need` up, keeping each answer in this browser's store as it arrives. */
async function lookUp(key: string, need: MusicRequest, opts: { onProgress?: (done: number, total: number) => void; parallel?: number } = {}) {
  await lookupMusic(need, postMusic, {
    ...opts,
    // each answer is kept as it arrives (re-reading first: the other pass may have added to the store meanwhile)
    onAnswer: async (answer) => { await catalogPut(key, merge(await load(key), answer, Date.now())); },
  });
}

const count = (r: MusicRequest) => r.albums.length + r.artists.length;

export const spotify: EngineApp = {
  personalities: PERSONALITIES as Personalities,

  async build(SQL, history, { key, timeZone, onStep }) {
    const want = musicWants(history);
    wanted.set(key, want);
    // first, what the pages show first: the most listened of all time and of the past year
    const yearAgo = Date.now() / 1000 - 365 * 86_400;
    const recent = musicWants({ ...history, plays: history.plays.filter((p) => (p.started_at ?? 0) >= yearAgo) });
    const first = top(want, QUICK);
    const firstRecent = top(recent, QUICK_RECENT);
    const quick = missing(await load(key), {
      albums: [...new Map([...first.albums, ...firstRecent.albums].map((a) => [a.id, a])).values()],
      artists: [...new Set([...first.artists, ...firstRecent.artists])],
    });
    if (count(quick)) {
      onStep(`Looking up ${num(quick.albums.length)} albums and ${num(quick.artists.length)} artists`);
      const total = count(quick);
      await lookUp(key, quick, { onProgress: (done) => { if (done === total || done % 100 < 20) onStep(`Looked up ${num(done)} of ${num(total)}`); } });
    }
    const store = await load(key);
    const { oldest, ...catalog } = view(store);
    onStep("Working out your stats");
    const db = buildSpotify(SQL, history, catalog, { timeZone });
    const left = count(missing(store, want));
    if (left) onStep(`${num(left)} more albums and artists are being looked up; their pictures and genres fill in on a later visit`);
    // while the rest is still being looked up, keep this build a little while: reopening stays quick, and a
    // rebuild soon after picks up what the background pass found
    return { db, validUntil: left ? Date.now() + PARTIAL_KEEP_MS : oldest + KEEP_MS };
  },

  async read(files, { timeZone, step }) {
    step(files.length === 1 ? `Reading ${files[0]!.name}` : `Reading ${files.length} files`);
    const { plays, files: n } = await readSpotifyFiles(files);
    const history = historyFile(plays, timeZone);
    const streams = history.plays.filter((p) => !p.flags.includes("not_stream")).length;
    step(`Found ${num(history.plays.length)} plays in ${num(n)} ${n === 1 ? "file" : "files"}: ${num(streams)} streams, `
      + `${num(history.plays.length - streams)} skipped (under 30 seconds)`);
    const hashes = await Promise.all(files.map(async (f) => sha256(await f.arrayBuffer())));
    const sourceSha = hashes.length === 1 ? hashes[0]! : await sha256(new TextEncoder().encode([...hashes].sort().join("\n")));
    return { history, sourceSha };
  },

  /** The rest of the library, looked up in the background (gently); the next visit builds with it. */
  async refresh(key) {
    const want = wanted.get(key);
    if (!want) return;
    const need = missing(await load(key), want);
    if (count(need)) await lookUp(key, need, { parallel: 1 });
  },
};
