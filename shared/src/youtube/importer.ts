/**
 * The steps between a person's Takeout and their stats, all in their browser: read watch-history.json out of
 * the .zip (or take the .json), parse it, look the videos up in the shared catalog, and produce the history
 * file that is stored for them.
 */
import { type HistoryFile, SCHEMA_VERSION } from "../records";
import { isZip, readFromZip, ZipRejected } from "../zip";
import { trimLabels } from "./catalog";
import type { BrowserCatalog, WireLookup } from "./wire";
import type { ParsedTakeout } from "./takeout";

export const WATCH_HISTORY = "watch-history.json";
/** Ids per catalog request (the Worker's limit). */
export const CATALOG_BATCH = 500;

/** watch-history.json's bytes, from a Takeout .zip or the .json itself. */
export async function readWatchHistory(file: Blob): Promise<Uint8Array> {
  if (await isZip(file)) {
    const data = await readFromZip(file, WATCH_HISTORY);
    if (!data) {
      throw new ZipRejected("This .zip has no watch-history.json. In Takeout, choose YouTube history and JSON as the history format.");
    }
    return data;
  }
  if (file.size > 1024 * 1024 * 1024) throw new ZipRejected("This file is over 1 GiB; is it the right one?");
  return new Uint8Array(await file.arrayBuffer());
}

export function parseJson(data: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new ZipRejected("This isn't a JSON file. In Takeout, choose JSON as the history format.");
  }
}

export function historyFile(t: Pick<ParsedTakeout, "plays" | "events" | "labels">): HistoryFile {
  return { schema: SCHEMA_VERSION, app: "youtube", plays: t.plays, games: [], snapshots: [], achievements: [], events: t.events,
    labels: t.labels, prime_choice: null };
}

/** What to look up: every watched video and ad, and the channel each watched video was credited to. */
export function catalogIds(h: HistoryFile): { videos: string[]; channels: string[] } {
  const videos = new Set<string>();
  const channels = new Set<string>();
  for (const p of h.plays) {
    videos.add(p.item_id);
    const c = h.labels[p.item_id]?.creator_id;
    if (c) channels.add(c);
  }
  for (const e of h.events) if (e.kind === "ad" && e.item_id) videos.add(e.item_id);
  return { videos: [...videos], channels: [...channels] };
}

export type CatalogPost = (body: { videos: string[]; channels: string[] }) => Promise<WireLookup>;

export interface LookupOptions {
  onProgress?: (done: number, total: number) => void;
  /** Each answer as it arrives (so a long lookup that fails part-way keeps what it already got). */
  onAnswer?: (answer: WireLookup) => void | Promise<void>;
  parallel?: number;
  /** Tries per request before giving up; only temporary failures (network, 429, 5xx) are tried again. */
  attempts?: number;
  /** Waiting between tries (replaced in tests). */
  sleep?: (ms: number) => Promise<void>;
}

/** A network error, "too many requests" or a server-side failure: worth trying again shortly. */
export function isTemporary(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status === "number") return status === 0 || status === 408 || status === 429 || status >= 500;
  return e instanceof TypeError;   // fetch's own network failures
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Look everything up, CATALOG_BATCH ids at a time, a few requests at once; the answers merged, in wire form.
 * A request that fails temporarily is tried again (1 s, 2 s, 4 s … apart); if one still fails, the lookup stops
 * and throws, having handed every answer it got to `onAnswer`.
 */
export async function lookupAll(ids: { videos: string[]; channels: string[] }, post: CatalogPost, opts: LookupOptions = {}): Promise<WireLookup> {
  const { onProgress = () => {}, onAnswer, parallel = 4, attempts = 5, sleep = defaultSleep } = opts;
  const batches: { videos: string[]; channels: string[] }[] = [];
  for (let i = 0; i < ids.videos.length; i += CATALOG_BATCH) batches.push({ videos: ids.videos.slice(i, i + CATALOG_BATCH), channels: [] });
  for (let i = 0; i < ids.channels.length; i += CATALOG_BATCH) batches.push({ videos: [], channels: ids.channels.slice(i, i + CATALOG_BATCH) });
  if (!batches.length) batches.push({ videos: [], channels: [] }); // still fetch the category names
  const out: WireLookup = { v: 2, videos: {}, channels: {}, categories: {}, pending: { videos: [], channels: [] } };
  let next = 0;
  let done = 0;
  let failed: unknown = null;
  const total = ids.videos.length + ids.channels.length;

  async function ask(b: { videos: string[]; channels: string[] }): Promise<WireLookup> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await post(b);
      } catch (e) {
        if (attempt >= attempts || !isTemporary(e) || failed) throw e;
        await sleep(1000 * 2 ** (attempt - 1) * (0.75 + Math.random() / 2));
      }
    }
  }

  const worker = async () => {
    while (next < batches.length && !failed) {
      const b = batches[next++]!;
      let r: WireLookup;
      try {
        r = await ask(b);
      } catch (e) {
        failed ??= e;
        return;
      }
      Object.assign(out.videos, r.videos);
      Object.assign(out.channels, r.channels);
      Object.assign(out.categories, r.categories);
      out.pending.videos.push(...r.pending.videos);
      out.pending.channels.push(...r.pending.channels);
      await onAnswer?.(r);
      done += b.videos.length + b.channels.length;
      onProgress(done, total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
  if (failed) throw failed;
  return out;
}

/** The history file to store: the export's own titles and names kept only where the catalog can't supply them. */
export function storedFile(h: HistoryFile, catalog: Pick<BrowserCatalog, "videos" | "channels">): HistoryFile {
  return { ...h, labels: trimLabels(h.labels, catalog.videos, catalog.channels) };
}
