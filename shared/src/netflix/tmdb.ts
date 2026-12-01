/**
 * Public facts about shows and movies from TMDB (The Movie Database), as the Worker's catalog returns them
 * (POST /api/catalog/tmdb). The same shapes as the Python app's tmdb_titles / tmdb_episodes tables.
 */

/** "Money Heist" and "money-heist!" are the same query (TMDB names are matched loosely, like the Python app). */
export function norm(s: string): string {
  return s.toLowerCase().replace(/&/g, "and").replace(/[^0-9a-z]+/g, " ").trim();
}

export type Media = "tv" | "movie";
export const queryKey = (media: Media, name: string) => `${media}|${norm(name)}`;

export interface TmdbTitle {
  media_type: Media;
  tmdb_id: number;
  name: string | null;
  year: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  genres: string[];
  overview: string | null;
  runtime_min: number | null;     // a movie's runtime, or a show's typical episode length
  seasons: number | null;
  episodes: number | null;
  first_air_date: string | null;
  country: string | null;         // the title's production country, not the viewer's
}

/** [season, number, name, runtime_min, still_path, air_date] */
export type TmdbEpisode = [number, number, string | null, number | null, string | null, string | null];

/** How a one-off title with a colon was settled: a movie, or an episode of a show. */
export interface Resolution {
  kind: "movie" | "episode";
  show: string | null;
  episode: string | null;
}

export interface TmdbRequest {
  shows: string[];
  movies: string[];
  /** One-off titles with a colon ("Spider-Man: Into the Spider-Verse"): movie or episode? */
  unknown: string[];
}

export interface TmdbLookup {
  /** By queryKey; null when TMDB has nothing for it. */
  titles: Record<string, TmdbTitle | null>;
  resolutions: Record<string, Resolution>;
  /** Show names that are really an arc of a longer-named show ("One Piece: East Blue" → One Piece, "East Blue"). */
  parents: Record<string, { parent: string; season: string }>;
  /** Every episode of each matched show, by TMDB id. */
  episodes: Record<string, TmdbEpisode[]>;
  /** Not looked up yet (this request's budget ran out): ask again. */
  pending: TmdbRequest;
}

export const TMDB_IMG = "https://image.tmdb.org/t/p/";
export const img = (path: string | null | undefined, size = "w342"): string | null => (path ? `${TMDB_IMG}${size}${path}` : null);

/** At most this many of each per request (the Worker refuses more). */
export const TMDB_BATCH = { shows: 10, movies: 40, unknown: 10 } as const;
