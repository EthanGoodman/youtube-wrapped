/**
 * Spotify's streaming history, read in the browser (port of the Python app's connectors/spotify/ingest.py):
 *   extended   Streaming_History_Audio_*.json   (Privacy → Extended streaming history; lifetime, per play)
 *   account    StreamingHistory_music_*.json    (the quicker "Account data" download; about the last year, no ids)
 * either or both, as the .zip Spotify sends or the .json files. Kept per play: the track, its artist and album
 * (public names), when it ended and how long it played. Never the IP address, country, username, device or user
 * agent. Podcasts, audiobooks and video plays are skipped.
 */
import { type HistoryFile, type Label, type Play, SCHEMA_VERSION } from "../records";
import { cmpStr, pyRound } from "../stats/py";
import { localDay } from "../youtube/takeout";
import { isZip, readAllFromZip, ZipRejected } from "../zip";

export const EXTENDED_PREFIX = "streaming_history_audio_";
export const ACCOUNT_PREFIX = "streaminghistory_music_";
/** A play counts as a stream from 30 seconds (Spotify's own rule); shorter ones are skips. */
export const MIN_STREAM_MS = 30_000;

export interface SpotifyPlay {
  source: "extended" | "account";
  /** UTC seconds: Spotify stamps when the play ended. */
  end: number;
  ms: number;
  track: string;
  artist: string;
  album: string | null;
  /** spotify:track:<id> (extended only). */
  uri: string | null;
}

const isHistory = (base: string) => base.endsWith(".json") && (base.startsWith(EXTENDED_PREFIX) || base.startsWith(ACCOUNT_PREFIX));

/** Python's datetime.fromisoformat(...).timestamp() for "2024-05-01T13:45:07Z". */
function isoEpoch(s: string): number {
  const ms = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? Date.parse(s) : Number.NaN;   // Spotify's times are always UTC
  if (Number.isNaN(ms)) throw new ZipRejected(`A play has an unreadable time (${s.slice(0, 40)}).`);
  return ms / 1000;
}

/** "2024-05-01 13:45" (UTC) → seconds. */
function minuteEpoch(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new ZipRejected(`A play has an unreadable time (${s.slice(0, 40)}).`);
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) / 1000;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const int = (v: unknown): number => (typeof v === "number" ? Math.trunc(v) : Number.parseInt(String(v ?? 0), 10) || 0);

/** Extended history rows → plays (music tracks only: podcasts, audiobooks, local files and removed tracks have no track). */
export function parseExtended(rows: unknown[]): SpotifyPlay[] {
  const out: SpotifyPlay[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const uri = str(o.spotify_track_uri);
    const track = str(o.master_metadata_track_name);
    if (!uri || !track) continue;
    out.push({ source: "extended", end: isoEpoch(String(o.ts)), ms: int(o.ms_played), track,
      artist: str(o.master_metadata_album_artist_name) ?? "Unknown artist", album: str(o.master_metadata_album_album_name), uri });
  }
  return out;
}

/** Account-data rows ("endTime": "2024-05-01 13:45" UTC) → plays. No ids or albums. */
export function parseAccount(rows: unknown[]): SpotifyPlay[] {
  const out: SpotifyPlay[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const track = str(o.trackName);
    const endTime = str(o.endTime);
    if (!track || !endTime) continue;
    out.push({ source: "account", end: minuteEpoch(endTime), ms: int(o.msPlayed), track, artist: str(o.artistName) ?? "Unknown artist",
      album: null, uri: null });
  }
  return out;
}

const MAX_JSON = 512 * 1024 * 1024;

/** Every play in these files (the .zip, or the .json files themselves). */
export async function readSpotifyFiles(files: (File | Blob)[]): Promise<{ plays: SpotifyPlay[]; files: number }> {
  const decoder = new TextDecoder();
  const named: [string, Uint8Array][] = [];
  for (const f of files) {
    if (await isZip(f)) named.push(...await readAllFromZip(f, (b) => isHistory(b.toLowerCase())));
    else {
      const name = "name" in f ? f.name : "";
      if (!isHistory(name.toLowerCase())) {
        throw new ZipRejected(`${name.slice(0, 80)} isn't a Spotify streaming history file (Streaming_History_Audio_*.json).`);
      }
      if (f.size > MAX_JSON) throw new ZipRejected(`${name.slice(0, 80)} is too big to be a Spotify history file.`);
      named.push([name, new Uint8Array(await f.arrayBuffer())]);
    }
  }
  if (!named.length) {
    throw new ZipRejected("No Streaming_History_Audio_*.json or StreamingHistory_music_*.json here. Use the .zip from Spotify's privacy page.");
  }
  const plays: SpotifyPlay[] = [];
  for (const [name, data] of named) {
    let rows: unknown;
    try {
      rows = JSON.parse(decoder.decode(data));
    } catch {
      throw new ZipRejected(`${name.slice(0, 80)} isn't readable JSON.`);
    }
    if (!Array.isArray(rows)) throw new ZipRejected(`${name.slice(0, 80)} isn't a Spotify streaming history file.`);
    plays.push(...(name.toLowerCase().startsWith(EXTENDED_PREFIX) ? parseExtended(rows) : parseAccount(rows)));
  }
  return { plays, files: named.length };
}

/** Python's store.slug: lower-case, runs of anything but a-z0-9 → "-", parts joined by "|". */
export const slug = (...parts: (string | null)[]) =>
  parts.map((p) => (p ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")).join("|");

/** Spotify's id when the export has it; otherwise a name-based id (account data). */
export const trackId = (uri: string | null, artist: string, track: string) =>
  uri ? `track:${uri.slice(uri.lastIndexOf(":") + 1)}` : `track:${slug(artist, track)}`;

/** A track id with its name variant: "track:<id>~2" when Spotify named the same track differently in some plays. */
export const baseId = (itemId: string) => itemId.split("~")[0]!;

/**
 * The history to store, in the order the stats are built: by end time, then track name, then source. When both
 * exports are given, the account download repeats the extended plays (to the minute only), so on days the
 * extended history covers its rows win; account rows take the id the extended export uses for the same name.
 * Labels keep each track's name, artist and album; when Spotify wrote them differently over the years (an
 * artist renamed, an album re-released), each way gets its own label ("track:<id>~1"…), so every play is
 * credited to the artist and album as written then.
 */
export function historyFile(input: SpotifyPlay[], timeZone: string): HistoryFile {
  const plays = [...input].sort((a, b) => a.end - b.end || cmpStr(a.track, b.track) || cmpStr(a.source, b.source));
  const uriFor = new Map<string, string>();
  for (const p of plays) if (p.uri) uriFor.set(`${p.artist}\u0000${p.track}`, p.uri);
  const extendedDays = new Set(plays.filter((p) => p.source === "extended").map((p) => localDay(p.end, timeZone).day));
  const kept = plays.filter((p) => p.source === "extended" || !extendedDays.has(localDay(p.end, timeZone).day));

  const out: Play[] = [];
  const labels: Record<string, Label> = {};
  const variants = new Map<string, string[]>();   // base id -> its name variants, in first-seen order
  const clip = (s: string) => [...s].slice(0, 500).join("");
  for (const p of kept) {
    const uri = p.uri ?? uriFor.get(`${p.artist}\u0000${p.track}`) ?? null;
    const base = trackId(uri, p.artist, p.track);
    const label: Label = { title: clip(p.track), creator_id: null, creator: clip(p.artist), album: p.album ? clip(p.album) : null };
    const sig = JSON.stringify([label.title, label.creator, label.album]);
    const seen = variants.get(base) ?? [];
    let n = seen.indexOf(sig);
    if (n < 0) {
      n = seen.push(sig) - 1;
      variants.set(base, seen);
      labels[n ? `${base}~${n}` : base] = label;
    }
    const start = p.end - p.ms / 1000;
    const { day, offsetMin } = localDay(start, timeZone);
    out.push({ app: "spotify", item_id: n ? `${base}~${n}` : base, day, started_at: Math.max(start, 0), tz_offset_min: offsetMin,
      duration_s: Math.min(pyRound(p.ms / 1000), 86_400), flags: p.ms >= MIN_STREAM_MS ? [] : ["not_stream"] });
  }
  return { schema: SCHEMA_VERSION, app: "spotify", plays: out, games: [], snapshots: [], achievements: [], events: [], labels, prime_choice: null };
}
