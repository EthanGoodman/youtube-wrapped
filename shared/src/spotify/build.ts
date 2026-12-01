/**
 * Build the stats tables for Spotify from a person's history file and the music catalog, in memory, the way the
 * Python app's connectors/spotify/ingest.py build() does: one listen per stream (30 seconds or more; shorter plays
 * are counted per track as skips), tracks with their albums, artists, album art, artist photos and genres.
 */
import type { SqlJsStatic } from "sql.js";
import type { HistoryFile } from "../records";
import { Db, type Params } from "../stats/db";
import { localIso } from "../stats/py";
import { GENERIC_INDEXES, GENERIC_SCHEMA, LOOKUP_INDEXES } from "../stats/schema";
import { localDay } from "../youtube/takeout";
import { type ArtistFacts, displayGenre, type MusicRequest, NOT_GENRES, type Picture } from "./catalog";
import { baseId, slug } from "./importer";

/** Two reports of the same track starting this close together are one listen (connectors/music.py). */
const SAME_PLAY_S = 30;

export interface MusicCatalog {
  albums: Record<string, Picture | null>;
  artists: Record<string, ArtistFacts>;
}

export interface SpotifyBuildOptions {
  timeZone: string;
  builtAt?: string;
  sessionGapS?: number;
}

/** Our id for an album (the export has album names, not ids). */
export const albumKey = (artist: string, album: string) => `album:${slug(artist, album)}`;

/**
 * What to look up for this history, most listened first: each album with one of its tracks to ask with (the one
 * played longest), and each artist.
 */
export function musicWants(history: HistoryFile): MusicRequest {
  const albums = new Map<string, { ms: number; best: number; track: string }>();
  const perTrack = new Map<string, number>();
  const artists = new Map<string, number>();
  for (const p of history.plays) {
    perTrack.set(p.item_id, (perTrack.get(p.item_id) ?? 0) + (p.duration_s ?? 0));   // per name variant: each has its album
    const l = history.labels[p.item_id];
    if (l?.creator) artists.set(l.creator, (artists.get(l.creator) ?? 0) + (p.duration_s ?? 0));
  }
  for (const [id, secs] of perTrack) {
    const l = history.labels[id];
    const base = baseId(id);
    if (!l?.album || !l.creator || !base.startsWith("track:") || base.includes("|")) continue;   // name-based ids can't be asked about
    const track = base.slice("track:".length);
    if (!/^[A-Za-z0-9]{22}$/.test(track)) continue;
    const key = albumKey(l.creator, l.album);
    const a = albums.get(key) ?? { ms: 0, best: -1, track };
    a.ms += secs;
    if (secs > a.best) Object.assign(a, { best: secs, track });
    albums.set(key, a);
  }
  const byMost = <T>(m: Map<string, T>, size: (v: T) => number) => [...m].sort((x, y) => size(y[1]) - size(x[1]) || (x[0] < y[0] ? -1 : 1));
  return {
    albums: byMost(albums, (a) => a.ms).map(([id, a]) => ({ id, track: a.track })),
    artists: byMost(artists, (s) => s).map(([name]) => name),
  };
}

const WATCH_COLS = ["entry_id", "kind", "video_id", "channel_id", "start_epoch", "local_iso", "local_date", "year", "month", "local_hour",
  "local_minute", "local_dow", "duration_s", "est_s", "max_s", "est_method", "gap_next_s", "session_id", "bucket", "short_basis",
  "is_background", "is_live", "delayed_fix", "category_id", "published_epoch"];
const ITEM_COLS = ["item_id", "status", "title", "creator_id", "thumb_small", "thumb_large", "duration_s", "published_at", "category_id", "url", "extra", "album_id"];
const CREATOR_COLS = ["creator_id", "status", "title", "handle", "avatar_url", "subscriber_count", "item_count", "country", "created_at", "url", "extra"];
const ALBUM_COLS = ["album_id", "title", "creator_id", "cover_small", "cover_large", "released", "extra"];

interface Listen { id: number; item: string; artist: string; start: number; offset: number; secs: number; session: number }

export function buildSpotify(SQL: SqlJsStatic, history: HistoryFile, catalog: MusicCatalog, opts: SpotifyBuildOptions): Db {
  if (history.app !== "spotify") throw new Error("not a Spotify history file");
  const gap = opts.sessionGapS ?? 1800;
  const items = new Map<string, Params>();
  const creators = new Map<string, string>();   // artist id -> name
  const albums = new Map<string, [title: string, artistId: string]>();
  const counts = new Map<string, { plays: number; skips: number }>();
  const itemArtist = new Map<string, string>();
  let listens: Listen[] = [];

  history.plays.forEach((p, i) => {
    // the play's own label (its name variant), the track's own id
    const l = history.labels[p.item_id];
    const id = baseId(p.item_id);
    const track = l?.title ?? id;
    const artist = l?.creator ?? "Unknown artist";
    const artistId = `artist:${slug(artist)}`;
    const albumId = l?.album ? albumKey(artist, l.album) : null;
    const c = counts.get(id) ?? { plays: 0, skips: 0 };
    c.plays += 1;
    counts.set(id, c);
    if (albumId && !albums.has(albumId)) albums.set(albumId, [l!.album!, artistId]);
    // a track takes its first play's names, or the first that names an album (as the Python build)
    if (!items.has(id) || (albumId && !items.get(id)![11])) {
      const uri = id.startsWith("track:") && !id.includes("|") ? id.slice(6) : null;
      items.set(id, [id, "ok", track, artistId, null, null, null, null, null,
        uri && /^[A-Za-z0-9]{22}$/.test(uri) ? `https://open.spotify.com/track/${uri}` : null, null, albumId]);
      itemArtist.set(id, artistId);
    }
    if (!creators.has(artistId)) creators.set(artistId, artist);
    if (p.flags.includes("not_stream")) {
      c.skips += 1;
      return;
    }
    const start = p.started_at ?? 0;
    listens.push({ id: i + 1, item: id, artist: artistId, start, offset: p.tz_offset_min ?? localDay(start, opts.timeZone).offsetMin,
      secs: p.duration_s ?? 0, session: 0 });
  });

  // one listen per play when a track is reported twice within SAME_PLAY_S seconds (by start; equal starts keep order)
  listens = listens.map((v, i) => [v, i] as const).sort((a, b) => a[0].start - b[0].start || a[1] - b[1]).map(([v]) => v);
  const kept: Listen[] = [];
  const lastStart = new Map<string, number>();
  for (const v of listens) {
    const prev = lastStart.get(v.item);
    if (prev !== undefined && v.start - prev <= SAME_PLAY_S) continue;
    kept.push(v);
    lastStart.set(v.item, v.start);
  }
  // sessions: a new one after a gap of more than `gap` seconds
  let session = 0;
  let prevEnd: number | null = null;
  for (const v of kept) {
    if (prevEnd === null || v.start - prevEnd > gap) session += 1;
    v.session = session;
    prevEnd = Math.max(prevEnd ?? 0, v.start + v.secs);
  }

  const watches: Params[] = kept.map((v) => {
    const iso = localIso(v.start, v.offset);
    const d = iso.slice(0, 10);
    const hour = +iso.slice(11, 13);
    return [v.id, "track", v.item, v.artist, v.start, iso, d, +d.slice(0, 4), d.slice(0, 7), hour, hour * 60 + +iso.slice(14, 16),
      (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7, v.secs, v.secs, null, "exact", null, v.session, "music", null, 0, 0, 0, null, null];
  });

  // album art on albums and their tracks, photos on artists (nothing until the catalog has them)
  const albumRows: Params[] = [...albums].map(([id, [title, artistId]]) => {
    const art = catalog.albums[id] ?? null;
    return [id, title, artistId, art?.small ?? null, art?.large ?? null, null, null];
  });
  const itemRows: Params[] = [...items.values()].map((row) => {
    const art = row[11] ? catalog.albums[row[11] as string] ?? null : null;
    const c = counts.get(row[0] as string)!;
    const out = [...row];
    if (art) [out[4], out[5]] = [art.small, art.large];
    out[10] = `{"plays": ${c.plays}, "skips": ${c.skips}}`;   // as Python's json.dumps writes it
    return out;
  });
  const creatorRows: Params[] = [...creators].map(([id, name]) =>
    [id, "ok", name, null, catalog.artists[name]?.photo?.small ?? null, null, null, null, null, null, null]);
  // genres per track: its artist's (Last.fm tags are per artist)
  const genres: Params[] = [];
  for (const [itemId] of items) {
    const name = creators.get(itemArtist.get(itemId)!)!;
    for (const g of catalog.artists[name]?.genres ?? []) if (!NOT_GENRES.has(g)) genres.push([itemId, displayGenre(g)]);
  }

  const db = new Db(new SQL.Database());
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;");
  db.exec(GENERIC_SCHEMA);
  db.exec("BEGIN");
  db.insertRows("watches", WATCH_COLS, watches);
  db.insertRows("items", ITEM_COLS, itemRows);
  db.insertRows("creators", CREATOR_COLS, creatorRows);
  db.insertRows("albums", ALBUM_COLS, albumRows);
  db.insertRows("item_genres", ["item_id", "genre"], genres);
  db.exec(GENERIC_INDEXES + LOOKUP_INDEXES);
  db.setMeta("extra_capabilities", genres.length ? "time_of_day,genres" : "time_of_day");
  db.setMeta("built_at", opts.builtAt ?? new Date().toISOString());
  db.setMeta("timezone", opts.timeZone);
  db.exec("COMMIT");
  db.exec("ANALYZE");
  return db;
}
