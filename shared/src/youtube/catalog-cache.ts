/**
 * The catalog facts a browser keeps between visits, so a rebuild or a new import only asks the server for
 * videos and channels it hasn't seen (or hasn't seen in a while). Kept in wire form with the time each
 * entry was fetched; nothing is kept past 30 days (YouTube API terms).
 */
import type { BrowserCatalog, CatalogChannel, CatalogVideo, WireChannel, WireLookup, WireVideo } from "./wire";
import { decodeChannel, decodeVideo } from "./wire";

export const KEEP_MS = 30 * 86_400_000;
/** Entries this old are refreshed in the background, so they're replaced before they expire. */
export const REFRESH_AFTER_MS = 23 * 86_400_000;

interface Entry<W> {
  w: W;
  at: number;
}

export interface StoredCatalog {
  videos: Record<string, Entry<WireVideo>>;
  channels: Record<string, Entry<WireChannel>>;
  categories: Record<string, string>;
  categoriesAt: number;
}

export interface Ids {
  videos: string[];
  channels: string[];
}

export const emptyCatalog = (): StoredCatalog => ({ videos: {}, channels: {}, categories: {}, categoriesAt: 0 });

/** The same catalog without anything past 30 days. */
export function prune(store: StoredCatalog, now: number): StoredCatalog {
  const fresh = <W>(m: Record<string, Entry<W>>) => Object.fromEntries(Object.entries(m).filter(([, e]) => now - e.at < KEEP_MS));
  const keepCategories = now - store.categoriesAt < KEEP_MS;
  return { videos: fresh(store.videos), channels: fresh(store.channels), categories: keepCategories ? store.categories : {},
    categoriesAt: keepCategories ? store.categoriesAt : 0 };
}

/** Ids not in the store (it should be pruned first). */
export function missing(store: StoredCatalog, ids: Ids): Ids {
  return { videos: ids.videos.filter((id) => !store.videos[id]), channels: ids.channels.filter((id) => !store.channels[id]) };
}

/** Up to `cap` of the oldest entries among `ids` that are due for a refresh. */
export function dueForRefresh(store: StoredCatalog, ids: Ids, now: number, cap = 10_000): Ids {
  const due = (m: Record<string, Entry<unknown>>, list: string[]) => list.filter((id) => m[id] && now - m[id].at >= REFRESH_AFTER_MS)
    .sort((a, b) => m[a]!.at - m[b]!.at);
  const videos = due(store.videos, ids.videos);
  const channels = due(store.channels, ids.channels);
  const vCap = Math.min(videos.length, cap);
  return { videos: videos.slice(0, vCap), channels: channels.slice(0, Math.max(0, cap - vCap)) };
}

/** Add what the server answered (entries it couldn't look up yet are left out, to be asked again). */
export function merge(store: StoredCatalog, answer: WireLookup, now: number): StoredCatalog {
  const videos = { ...store.videos };
  const channels = { ...store.channels };
  for (const [id, w] of Object.entries(answer.videos)) videos[id] = { w, at: now };
  for (const [id, w] of Object.entries(answer.channels)) channels[id] = { w, at: now };
  const gotCategories = Object.keys(answer.categories).length > 0;
  return { videos, channels, categories: gotCategories ? { ...store.categories, ...answer.categories } : store.categories,
    categoriesAt: gotCategories ? now : store.categoriesAt };
}

/** The facts for these ids, decoded, and when the oldest of them was fetched (a build is good until then + 30 days). */
export function view(store: StoredCatalog, ids: Ids): { catalog: BrowserCatalog; oldest: number } {
  const videos: Record<string, CatalogVideo> = {};
  const channels: Record<string, CatalogChannel> = {};
  let oldest = Infinity;
  const pending: Ids = { videos: [], channels: [] };
  for (const id of ids.videos) {
    const e = store.videos[id];
    if (!e) pending.videos.push(id);
    else {
      videos[id] = decodeVideo(id, e.w);
      oldest = Math.min(oldest, e.at);
    }
  }
  for (const id of ids.channels) {
    const e = store.channels[id];
    if (!e) pending.channels.push(id);
    else {
      channels[id] = decodeChannel(e.w);
      oldest = Math.min(oldest, e.at);
    }
  }
  if (Object.keys(store.categories).length) oldest = Math.min(oldest, store.categoriesAt);
  return { catalog: { videos, channels, categories: store.categories, pending }, oldest };
}
