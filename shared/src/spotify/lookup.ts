/**
 * Looking music up through the Worker (POST /api/catalog/music), and what this browser keeps of the answers:
 * every album's art and artist's photo and genres already looked up, for 30 days, so a rebuild only asks about
 * new ones. A large library is looked up most-listened first: the stats can be built once the top of it is in,
 * and the rest fills in afterwards.
 */
import { type BatchOptions, type BatchSpec, chunks, lookupInBatches } from "../batches";
import { type ArtistFacts, MUSIC_BATCH, type MusicLookup, type MusicRequest, type Picture } from "./catalog";

export type MusicPost = (body: MusicRequest) => Promise<MusicLookup>;
export const KEEP_MS = 30 * 86_400_000;

const size = (r: MusicRequest) => r.albums.length + r.artists.length;
const empty = (): MusicLookup => ({ albums: {}, artists: {}, pending: { albums: [], artists: [] } });

const SPEC: BatchSpec<MusicRequest, MusicLookup> = {
  split: (r) => [...chunks(r.albums, MUSIC_BATCH.albums).map((albums) => ({ albums, artists: [] })),
    ...chunks(r.artists, MUSIC_BATCH.artists).map((artists) => ({ albums: [], artists }))],
  size,
  empty,
  merge(out, r) {
    Object.assign(out.albums, r.albums);
    Object.assign(out.artists, r.artists);
  },
  pendingOf: (r) => r.pending,
  leave(out, p) {
    out.pending.albums.push(...p.albums);
    out.pending.artists.push(...p.artists);
  },
};

export function lookupMusic(req: MusicRequest, post: MusicPost, opts: BatchOptions<MusicLookup> = {}): Promise<MusicLookup> {
  // a service that's rate-limiting answers nothing for a while: wait before asking again
  return lookupInBatches(req, post, SPEC, { parallel: 2, stallWaitMs: 5000, ...opts });
}

/** What this browser keeps: each answer with when it was fetched (ms). */
export interface StoredMusic {
  v: 1;
  albums: Record<string, { at: number; art: Picture | null }>;
  artists: Record<string, { at: number; facts: ArtistFacts }>;
}

export const emptyStore = (): StoredMusic => ({ v: 1, albums: {}, artists: {} });

/** Drop answers older than 30 days (and anything from an older format). */
export function prune(store: StoredMusic | undefined, now: number): StoredMusic {
  if (!store || store.v !== 1) return emptyStore();
  const fresh = <T extends { at: number }>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([, v]) => now - v.at < KEEP_MS));
  return { v: 1, albums: fresh(store.albums), artists: fresh(store.artists) };
}

/** What `want` still needs, in its order (most listened first). */
export function missing(store: StoredMusic, want: MusicRequest): MusicRequest {
  return { albums: want.albums.filter((a) => !(a.id in store.albums)), artists: want.artists.filter((a) => !(a in store.artists)) };
}

export function merge(store: StoredMusic, answer: MusicLookup, now: number): StoredMusic {
  const albums = { ...store.albums };
  const artists = { ...store.artists };
  for (const [id, art] of Object.entries(answer.albums)) albums[id] = { at: now, art };
  for (const [name, facts] of Object.entries(answer.artists)) artists[name] = { at: now, facts };
  return { v: 1, albums, artists };
}

/** The catalog the build reads, and when its oldest answer was fetched. */
export function view(store: StoredMusic): { albums: Record<string, Picture | null>; artists: Record<string, ArtistFacts>; oldest: number } {
  let oldest = Infinity;
  const albums: Record<string, Picture | null> = {};
  const artists: Record<string, ArtistFacts> = {};
  for (const [id, v] of Object.entries(store.albums)) { albums[id] = v.art; oldest = Math.min(oldest, v.at); }
  for (const [name, v] of Object.entries(store.artists)) { artists[name] = v.facts; oldest = Math.min(oldest, v.at); }
  return { albums, artists, oldest: Number.isFinite(oldest) ? oldest : Date.now() };
}

/** The first `n` of each list: the part of a library looked up before the stats are built. */
export const top = (r: MusicRequest, n: number): MusicRequest => ({ albums: r.albums.slice(0, n), artists: r.artists.slice(0, n) });
