/**
 * Album art, artist photos and genres for music, cached in the shared catalog (app 'spotify') for 30 days so each
 * album and artist is looked up once for everyone (port of the Python app's connectors/spotify/art.py and lastfm.py):
 *   kind 'album'    item_id = our album id; extra = {small, large} (status 'missing' = no art)
 *   kind 'artist'   item_id = the artist's name; extra = {small, large} from Deezer (status 'missing' = no photo)
 *   kind 'genres'   item_id = the artist's name; extra = {genres} from Last.fm
 * No keys are needed for pictures; genres need LASTFM_API_KEY (without it they're left out, never guessed).
 * A request makes a fixed number of outside calls; a service that's rate-limiting is left alone for the rest of
 * the request. Whatever wasn't looked up comes back as `pending`.
 */
import { albumArt, type ArtistFacts, artistPhoto, genresFrom, type MusicLookup, type MusicRequest, type Picture } from "../../../shared/src/spotify/catalog";

export const KEEP_SECONDS = 30 * 86400;
const OEMBED = "https://open.spotify.com/oembed";
const DEEZER = "https://api.deezer.com/search/artist";
const LASTFM = "https://ws.audioscrobbler.com/2.0/";
const PARALLEL = 6;
type Host = "spotify" | "deezer" | "lastfm";

export class MusicError extends Error {}
class OutOfBudget extends Error {}
class RateLimited extends Error {}

interface Row { item_id: string; kind: string; status: "ok" | "missing"; extra: string }

/** Run `fn` over `items`, a few at a time. */
async function pool<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

export class MusicLookups {
  private left: number;
  private readonly stopped = new Set<Host>();
  private readonly writes: D1PreparedStatement[] = [];

  constructor(private readonly db: D1Database, private readonly lastfmKey: string | undefined, private readonly now: number, budget = 90) {
    this.left = budget;
  }

  private async get(host: Host, url: URL): Promise<unknown> {
    if (this.stopped.has(host)) throw new RateLimited();
    for (let attempt = 1; ; attempt++) {
      if (this.left <= 0) throw new OutOfBudget();
      this.left--;
      let res: Response;
      try {
        res = await fetch(url, { headers: { accept: "application/json", "user-agent": "MyMediaShelf/1.0" } });
      } catch {
        if (attempt < 2) continue;
        throw new RateLimited();   // unreachable for now: try again later
      }
      if (res.status === 429) {
        this.stopped.add(host);
        throw new RateLimited();
      }
      if (res.status >= 500 && attempt < 2) continue;
      if (res.status >= 500) throw new RateLimited();
      if (!res.ok) return {};
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const code = data.error && typeof data.error === "object" ? (data.error as { code?: unknown }).code : data.error;
      if (host === "deezer" && code === 4) { this.stopped.add(host); throw new RateLimited(); }
      if (host === "lastfm" && (code === 10 || code === 26)) throw new MusicError("Last.fm rejected the site's API key.");
      if (host === "lastfm" && code === 29) { this.stopped.add(host); throw new RateLimited(); }
      return data;
    }
  }

  private async cached(kind: string, ids: string[]): Promise<Map<string, Row>> {
    const out = new Map<string, Row>();
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const { results } = await this.db.prepare(`SELECT item_id, kind, status, extra FROM catalog WHERE app = 'spotify' AND kind = ?
        AND item_id IN (${part.map(() => "?").join(",")}) AND updated_at >= ?`).bind(kind, ...part, this.now - KEEP_SECONDS).all<Row>();
      for (const r of results) out.set(r.item_id, r);
    }
    return out;
  }

  private save(kind: string, id: string, value: unknown | null): void {
    this.writes.push(this.db.prepare("INSERT OR REPLACE INTO catalog (app, item_id, kind, status, title, extra, updated_at) VALUES ('spotify', ?, ?, ?, ?, ?, ?)")
      .bind(id, kind, value === null ? "missing" : "ok", value === null ? null : id.slice(0, 500), JSON.stringify(value ?? {}), this.now));
  }

  async run(req: MusicRequest): Promise<MusicLookup> {
    const out: MusicLookup = { albums: {}, artists: {}, pending: { albums: [], artists: [] } };
    const albums = [...new Map(req.albums.map((a) => [a.id, a])).values()];
    const artists = [...new Set(req.artists)];
    const [albumRows, photoRows, genreRows] = await Promise.all([
      this.cached("album", albums.map((a) => a.id)), this.cached("artist", artists), this.cached("genres", artists)]);

    await pool(albums, async (a) => {
      const hit = albumRows.get(a.id);
      if (hit) { out.albums[a.id] = hit.status === "ok" ? JSON.parse(hit.extra) as Picture : null; return; }
      try {
        const url = new URL(OEMBED);
        url.searchParams.set("url", `https://open.spotify.com/track/${a.track}`);
        const art = albumArt(await this.get("spotify", url));
        this.save("album", a.id, art);
        out.albums[a.id] = art;
      } catch (e) {
        if (!(e instanceof OutOfBudget || e instanceof RateLimited)) throw e;
        out.pending.albums.push(a);
      }
    });

    await pool(artists, async (name) => {
      const facts: Partial<ArtistFacts> = {};
      const p = photoRows.get(name);
      const g = genreRows.get(name);
      let missing = false;
      if (p) facts.photo = p.status === "ok" ? JSON.parse(p.extra) as Picture : null;
      else {
        try {
          const url = new URL(DEEZER);
          url.searchParams.set("q", name);
          url.searchParams.set("limit", "5");
          facts.photo = artistPhoto(await this.get("deezer", url), name);
          this.save("artist", name, facts.photo);
        } catch (e) {
          if (!(e instanceof OutOfBudget || e instanceof RateLimited)) throw e;
          missing = true;
        }
      }
      if (g) facts.genres = (JSON.parse(g.extra) as { genres?: string[] }).genres ?? [];
      else if (!this.lastfmKey) facts.genres = null;   // no key on this server: genres stay out
      else {
        try {
          const url = new URL(LASTFM);
          for (const [k, v] of Object.entries({ method: "artist.gettoptags", artist: name, autocorrect: "1", api_key: this.lastfmKey, format: "json" })) {
            url.searchParams.set(k, v);
          }
          const data = await this.get("lastfm", url) as { toptags?: unknown };
          facts.genres = data.toptags ? genresFrom(data, name) : [];
          this.save("genres", name, { genres: facts.genres });
        } catch (e) {
          if (!(e instanceof OutOfBudget || e instanceof RateLimited)) throw e;
          missing = true;
        }
      }
      if (missing) out.pending.artists.push(name);
      else out.artists[name] = { photo: facts.photo ?? null, genres: facts.genres ?? null };
    });

    for (let i = 0; i < this.writes.length; i += 50) await this.db.batch(this.writes.slice(i, i + 50));
    return out;
  }
}
