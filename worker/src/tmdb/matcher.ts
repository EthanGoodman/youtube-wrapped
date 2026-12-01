/**
 * Match show and movie names to TMDB (port of the Python app's connectors/netflix/tmdb.py Matcher), cached in
 * the shared catalog (app 'tmdb') for 30 days, so each title is looked up once for everyone:
 *   kind 'tv' / 'movie'   item_id = the normalized name; extra = the TmdbTitle (status 'missing' = no match)
 *   kind 'episodes'       item_id = the show's TMDB id; extra = every episode
 *   kind 'resolve'        item_id = a one-off title; extra = how it was settled (movie, or an episode of a show)
 */
import { type Media, norm, queryKey, type Resolution, type TmdbEpisode, type TmdbTitle } from "../../../shared/src/netflix/tmdb";

export const KEEP_SECONDS = 30 * 86400;
const API = "https://api.themoviedb.org/3/";
type Json = Record<string, any>;

export class TmdbError extends Error {}
/** This request's share of TMDB calls is spent: hand the rest back as pending. */
export class OutOfBudget extends Error {}

interface Row {
  item_id: string;
  status: "ok" | "missing";
  extra: string;
}

export class Matcher {
  /** TMDB calls left for this request. */
  left: number;
  readonly titles = new Map<string, TmdbTitle | null>();
  readonly episodes = new Map<number, TmdbEpisode[]>();

  constructor(private readonly db: D1Database, private readonly token: string, private readonly now: number, budget = 250) {
    this.left = budget;
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<Json> {
    for (let attempt = 1; ; attempt++) {
      if (this.left <= 0) throw new OutOfBudget();
      this.left--;
      const url = new URL(API + path);
      for (const [k, v] of Object.entries({ language: "en-US", ...params })) url.searchParams.set(k, v);
      let res: Response;
      try {
        res = await fetch(url, { headers: { authorization: `Bearer ${this.token}`, accept: "application/json" } });
      } catch {
        if (attempt < 3) continue;
        throw new TmdbError("Couldn't reach TMDB.");
      }
      if (res.status === 404) return {};
      if (res.status === 401) throw new TmdbError("TMDB rejected the site's token.");
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const wait = Math.min(Number(res.headers.get("retry-after") ?? "1") || 1, 3);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      if (!res.ok) throw new TmdbError(`TMDB answered ${res.status}.`);
      return (await res.json()) as Json;
    }
  }

  private async cached(kind: string, id: string): Promise<Row | null> {
    return this.db.prepare("SELECT item_id, status, extra FROM catalog WHERE app = 'tmdb' AND kind = ? AND item_id = ? AND updated_at >= ?")
      .bind(kind, id, this.now - KEEP_SECONDS).first<Row>();
  }

  private async save(kind: string, id: string, status: "ok" | "missing", title: string | null, extra: unknown): Promise<void> {
    await this.db.prepare("INSERT OR REPLACE INTO catalog (app, item_id, kind, status, title, extra, updated_at) VALUES ('tmdb', ?, ?, ?, ?, ?, ?)")
      .bind(id, kind, status, status === "ok" ? title ?? id : null, JSON.stringify(extra), this.now).run();
  }

  /** Best search hit: an exact (normalized) name match if any, else the top result. */
  private async search(media: Media, query: string): Promise<(Json & { _exact: boolean }) | null> {
    const res: Json[] = (await this.get(`search/${media}`, { query })).results ?? [];
    if (!res.length) return null;
    const field = media === "tv" ? "name" : "title";
    const exact = res.filter((r) => norm(r[field] ?? "") === norm(query) || norm(r[`original_${field}`] ?? "") === norm(query));
    return { ...(exact[0] ?? res[0]!), _exact: exact.length > 0 };
  }

  private static title(media: Media, d: Json): TmdbTitle {
    let runtime: number | null;
    let name: string | null;
    let date: string | null;
    let country: string | null;
    if (media === "tv") {
      const runs: number[] = d.episode_run_time ?? [];
      runtime = runs.length ? pyRound(runs.reduce((a, b) => a + b, 0) / runs.length) : d.last_episode_to_air?.runtime ?? null;
      name = d.name ?? null;
      date = d.first_air_date ?? null;
      country = (d.origin_country ?? [])[0] ?? null;
    } else {
      runtime = d.runtime ?? null;
      name = d.title ?? null;
      date = d.release_date ?? null;
      country = (d.production_countries ?? [{}])[0]?.iso_3166_1 ?? null;
    }
    return {
      media_type: media, tmdb_id: d.id, name, year: (date ?? "").slice(0, 4) || null, poster_path: d.poster_path ?? null,
      backdrop_path: d.backdrop_path ?? null, genres: (d.genres ?? []).map((g: Json) => g.name), overview: d.overview ?? null,
      runtime_min: runtime || null, seasons: d.number_of_seasons ?? null, episodes: d.number_of_episodes ?? null,
      first_air_date: date || null, country,
    };
  }

  /** A show (media 'tv') or movie by name, from the catalog or TMDB. */
  async match(media: Media, query: string): Promise<TmdbTitle | null> {
    const key = queryKey(media, query);
    if (this.titles.has(key)) return this.titles.get(key)!;
    const hit = await this.cached(media, norm(query));
    let t: TmdbTitle | null;
    if (hit) {
      t = hit.status === "ok" ? (JSON.parse(hit.extra) as TmdbTitle) : null;
    } else {
      const found = await this.search(media, query);
      const details = found?.id ? await this.get(`${media}/${found.id}`) : null;
      t = details && details.id ? Matcher.title(media, details) : null;
      await this.save(media, norm(query), t ? "ok" : "missing", t?.name ?? null, t ?? {});
    }
    this.titles.set(key, t);
    return t;
  }

  /** Every season's episodes for a matched show (once); sets the show's typical episode length to the real average. */
  async ensureEpisodes(query: string, show: TmdbTitle): Promise<void> {
    const id = show.tmdb_id;
    if (this.episodes.has(id)) return;
    const hit = await this.cached("episodes", String(id));
    let rows: TmdbEpisode[];
    if (hit) {
      rows = JSON.parse(hit.extra) as TmdbEpisode[];
    } else {
      rows = [];
      for (let n = 1; n <= (show.seasons ?? 0); n++) {
        for (const ep of (await this.get(`tv/${id}/season/${n}`)).episodes ?? []) {
          rows.push([n, ep.episode_number ?? null, ep.name ?? null, ep.runtime ?? null, ep.still_path ?? null, ep.air_date ?? null]);
        }
      }
      if (!rows.length) rows = [[0, 0, null, null, null, null]];   // no season data: remember that
      await this.save("episodes", String(id), "ok", show.name, rows);
      const runs = rows.map((r) => r[3]).filter((r): r is number => Boolean(r));
      if (runs.length) {
        const updated = { ...show, runtime_min: pyRound(runs.reduce((a, b) => a + b, 0) / runs.length) };
        await this.save("tv", norm(query), "ok", updated.name, updated);
        this.titles.set(queryKey("tv", query), updated);
      }
    }
    this.episodes.set(id, rows);
  }

  /**
   * Netflix names some seasons after an arc ("One Piece: East Blue"), which then looks like its own show. When
   * such a name has no exact TMDB match but a shorter prefix does, that prefix is the show and the rest the season.
   */
  async parentOf(show: string, row: TmdbTitle | null): Promise<{ parent: string; season: string } | null> {
    if (!show.includes(": ")) return null;
    if (row && norm(row.name ?? "") === norm(show)) return null;
    let head = show;
    const rest: string[] = [];
    while (head.includes(": ")) {
      const cut = head.lastIndexOf(": ");
      rest.unshift(head.slice(cut + 2));
      head = head.slice(0, cut);
      const p = await this.match("tv", head);
      if (p && norm(p.name ?? "") === norm(head)) {
        await this.ensureEpisodes(head, p);
        return { parent: head, season: rest.join(": ") };
      }
    }
    return null;
  }

  /** A one-off title with a colon: a movie, or an episode of a show? */
  async resolve(title: string): Promise<Resolution> {
    const hit = await this.cached("resolve", title);
    if (hit) return JSON.parse(hit.extra) as Resolution;
    const movie = await this.search("movie", title);
    const cut = title.lastIndexOf(": ");
    const showName = cut >= 0 ? title.slice(0, cut) : "";
    const epName = cut >= 0 ? title.slice(cut + 2) : title;
    const tv = showName ? await this.search("tv", showName) : null;
    const r: Resolution = movie?._exact ? { kind: "movie", show: null, episode: null }
      : tv?._exact ? { kind: "episode", show: showName, episode: epName }
      : { kind: "movie", show: null, episode: null };
    await this.save("resolve", title, "ok", r.kind, r);
    return r;
  }
}

/** Python's round(): halves to even (the show's average episode length must match the Python app's). */
function pyRound(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
