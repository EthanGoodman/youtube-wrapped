/**
 * YouTube in the browser: a Takeout's watch-history.json into the stored history; stats built with the shared
 * catalog's facts about each video and channel, kept in this browser so a rebuild only asks about new ones.
 */
import PERSONALITIES from "../../../../shared/src/generated/personalities-youtube.json";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import { buildYouTube } from "../../../../shared/src/youtube/build";
import { dueForRefresh, emptyCatalog, type Ids, KEEP_MS, merge, missing, prune, type StoredCatalog, view } from "../../../../shared/src/youtube/catalog-cache";
import { catalogIds, historyFile, lookupAll, parseJson, readWatchHistory, storedFile } from "../../../../shared/src/youtube/importer";
import { parseTakeout } from "../../../../shared/src/youtube/takeout";
import type { BrowserCatalog, WireLookup } from "../../../../shared/src/youtube/wire";
import { ZipRejected } from "../../../../shared/src/zip";
import { sendJson } from "../../data/http";
import { catalogGet, catalogPut } from "../cache";
import { num, sha256 } from "../util";
import type { EngineApp } from "./types";

const postCatalog = (body: Ids) => sendJson<WireLookup>("POST", "/api/catalog/youtube", body);

/**
 * The catalog facts for these ids: from this browser's catalog store, asking the server only for what it
 * doesn't have yet (or has expired). Also says when the oldest fact was fetched.
 */
async function catalogFor(key: string, ids: Ids, onStep: (line: string) => void): Promise<{ catalog: BrowserCatalog; oldest: number }> {
  let store = prune((await catalogGet<StoredCatalog>(key)) ?? emptyCatalog(), Date.now());
  const need = missing(store, ids);
  const count = need.videos.length + need.channels.length;
  if (count || !Object.keys(store.categories).length) {
    const already = ids.videos.length + ids.channels.length - count;
    if (count) onStep(`Looking up ${num(need.videos.length)} videos and ${num(need.channels.length)} channels`
      + (already ? ` (${num(already)} already looked up)` : ""));
    // each answer is kept as it arrives (saved every few thousand), so a lookup that stops part-way
    // carries on from there next time instead of starting over
    let unsaved = 0;
    try {
      await lookupAll(need, postCatalog, {
        onProgress: (done, total) => {
          if (done === total || done % 5000 < 500) onStep(`Looked up ${num(done)} of ${num(total)}`);
        },
        onAnswer: async (answer) => {
          store = merge(store, answer, Date.now());
          if ((unsaved += Object.keys(answer.videos).length + Object.keys(answer.channels).length) >= 5000) {
            unsaved = 0;
            await catalogPut(key, store);
          }
        },
      });
    } finally {
      await catalogPut(key, store);
    }
  } else {
    await catalogPut(key, store);   // pruned
  }
  return view(store, ids);
}

export const youtube: EngineApp = {
  personalities: PERSONALITIES as Personalities,

  async build(SQL, history, { key, timeZone, onStep }) {
    const { catalog, oldest } = await catalogFor(key, catalogIds(history), onStep);
    onStep("Working out your stats");
    const db = buildYouTube(SQL, history, catalog, { timeZone });
    const pending = catalog.pending.videos.length + catalog.pending.channels.length;
    if (pending) onStep(`${num(pending)} titles couldn't be looked up today; they'll fill in on a later visit`);
    return { db, validUntil: pending ? null : oldest + KEEP_MS };   // partial lookups aren't kept
  },

  async read(files, { key, timeZone, step }) {
    if (files.length !== 1) throw new ZipRejected("Add one file: the Takeout .zip, or watch-history.json.");
    step("Reading watch-history.json");
    const raw = await readWatchHistory(files[0]!);
    const parsed = parseTakeout(parseJson(raw), timeZone);
    if (!parsed.plays.length) throw new ZipRejected("No watched videos in this file. Is YouTube history turned on for your account?");
    step(`Found ${num(parsed.plays.length)} videos watched and ${num(parsed.counts.ad)} ads (searches are never kept)`);
    const h = historyFile(parsed);
    const { catalog } = await catalogFor(key, catalogIds(h), step);
    return { history: storedFile(h, catalog), sourceSha: await sha256(raw as BufferSource) };
  },

  /**
   * Catalog facts get old: refresh the ones nearing 30 days in the background, a capped number per visit, so
   * they're replaced before they expire and a rebuild rarely has to wait for the server.
   */
  async refresh(key) {
    const store = prune((await catalogGet<StoredCatalog>(key)) ?? emptyCatalog(), Date.now());
    const due = dueForRefresh(store, { videos: Object.keys(store.videos), channels: Object.keys(store.channels) }, Date.now());
    if (!due.videos.length && !due.channels.length) return;
    const answer = await lookupAll(due, postCatalog, { parallel: 2 });   // gently: it's background work
    const latest = prune((await catalogGet<StoredCatalog>(key)) ?? emptyCatalog(), Date.now());   // an import may have added to it meanwhile
    await catalogPut(key, merge(latest, answer, Date.now()));
  },
};
