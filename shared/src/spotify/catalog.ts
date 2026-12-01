/**
 * Public facts about music, as the Worker's catalog returns them (POST /api/catalog/music): album art (Spotify's
 * public embed info, asked with one track of the album), artist photos (Deezer, exact name only) and genres
 * (Last.fm's top tags that read as genres). Port of the Python app's connectors/spotify/art.py and lastfm.py.
 */

export interface Picture {
  small: string;
  large: string;
}

export interface ArtistFacts {
  /** null when Deezer has nobody by exactly this name (the page shows the initial instead). */
  photo: Picture | null;
  /** Last.fm tags that read as genres (lower-case, as Last.fm writes them); null when not looked up. */
  genres: string[] | null;
}

export interface MusicRequest {
  /** Our album id (album:<artist>|<album>) and one of its tracks' Spotify ids, to ask with. */
  albums: { id: string; track: string }[];
  /** Artist names. */
  artists: string[];
}

export interface MusicLookup {
  /** By album id; null when Spotify has no art for it. */
  albums: Record<string, Picture | null>;
  artists: Record<string, ArtistFacts>;
  /** Not looked up yet (this request's budget ran out, or a service is rate-limiting): ask again later. */
  pending: MusicRequest;
}

/** At most this many of each per request (the Worker refuses more). */
export const MUSIC_BATCH = { albums: 40, artists: 20 } as const;

export const TRACK_ID = /^[A-Za-z0-9]{22}$/;

const SP_IMAGE = /^https:\/\/[a-z0-9.-]+\.(?:spotifycdn\.com|scdn\.co)\/image\/([0-9a-f]{20,64})$/;
// Spotify image ids start with a size code: ...1e02 = 300 px album art, ...b273 = 640 px
const SMALL = "ab67616d00001e02";
const LARGE = "ab67616d0000b273";

/** oEmbed answer → album art on i.scdn.co (the image ids work on Spotify's main image host). */
export function albumArt(answer: unknown): Picture | null {
  const m = SP_IMAGE.exec(String((answer as { thumbnail_url?: unknown } | null)?.thumbnail_url ?? ""));
  if (!m) return null;
  const small = `https://i.scdn.co/image/${m[1]}`;
  return { small, large: small.includes(SMALL) ? small.replace(SMALL, LARGE) : small };
}

/** Python's str.casefold, closely enough for names. */
const fold = (s: string) => s.toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ");

/** Deezer search answer → the photo of the artist with exactly this name (any case), skipping placeholders. */
export function artistPhoto(answer: unknown, name: string): Picture | null {
  const data = (answer as { data?: unknown } | null)?.data;
  for (const a of Array.isArray(data) ? data : []) {
    if (!a || typeof a !== "object" || fold(String((a as { name?: unknown }).name ?? "")) !== fold(name)) continue;
    const small = (a as { picture_medium?: unknown }).picture_medium;
    const large = (a as { picture_big?: unknown }).picture_big;
    if (typeof small === "string" && small && !small.includes("/images/artist//")) {   // Deezer's blank silhouette has no image hash
      return { small, large: typeof large === "string" && large ? large : small };
    }
    return null;
  }
  return null;
}

const MIN_COUNT = 25;   // a tag's weight (0-100, relative to the artist's top tag) to count as a genre
const MAX_GENRES = 3;
export const NOT_GENRES = new Set(["seen live", "favorites", "favourite", "favorite", "favourites", "love", "awesome", "beautiful",
  "cool", "best", "good", "amazing", "under 2000 listeners", "spotify", "all", "male vocalists", "female vocalists", "female vocalist",
  "male vocalist", "singer-songwriter", "american", "british", "english", "uk", "usa", "canadian", "australian", "swedish", "german",
  "french", "korean", "japanese", "united states", "united kingdom", "canada", "australia", "sweden", "germany", "france", "japan",
  "korea", "irish", "scottish", "dutch", "norwegian", "finnish", "italian", "spanish", "brazilian", "mexican"]);
const JUNK = /^\d{2,4}s?$|^my |favou?rite/;

/** Last.fm top tags → the ones that read as genres: weighty enough, not opinions, places or the artist's own name. */
export function genresFrom(data: unknown, artist: string): string[] {
  const raw = (data as { toptags?: { tag?: unknown } } | null)?.toptags?.tag;
  const tags = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  for (const t of tags) {
    const name = t && typeof t === "object" ? String((t as { name?: unknown }).name ?? "").trim().toLowerCase() : "";
    const count = Number.parseInt(String((t as { count?: unknown } | null)?.count ?? 0), 10) || 0;
    if (count < MIN_COUNT || !name || NOT_GENRES.has(name) || JUNK.test(name) || name === artist.toLowerCase() || [...name].length > 30
      || out.includes(name)) continue;
    out.push(name);
    if (out.length === MAX_GENRES) break;
  }
  return out;
}

/** How some tags should read once Title-Cased. */
const DISPLAY: Record<string, string> = { rnb: "R&B", "r&b": "R&B", "hip-hop": "Hip-Hop", "hip hop": "Hip-Hop", edm: "EDM", idm: "IDM",
  "lo-fi": "Lo-Fi", "uk garage": "UK Garage", "k-pop": "K-Pop", "j-pop": "J-Pop", dnb: "Drum and Bass", "drum n bass": "Drum and Bass" };

/** Python's str.title(): each run of letters starts upper-case, the rest lower. */
export function pyTitle(s: string): string {
  let out = "";
  let prevCased = false;
  for (const ch of s) {
    const cased = ch.toLowerCase() !== ch.toUpperCase();
    out += cased ? (prevCased ? ch.toLowerCase() : ch.toUpperCase()) : ch;
    prevCased = cased;
  }
  return out;
}

/** A genre as the pages show it. */
export const displayGenre = (g: string) => DISPLAY[g] ?? pyTitle(g);
