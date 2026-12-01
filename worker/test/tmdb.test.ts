/** TMDB matching, against the same fake TMDB as the Python app's backend/tests/test_netflix.py. */
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { norm, queryKey } from "../../shared/src/netflix/tmdb";
import { dailyCleanup } from "../src/cleanup";
import { tmdbLookup } from "../src/routes/tmdb";
import { KEEP_SECONDS } from "../src/tmdb/matcher";
import { call, resetLimits, signIn } from "./helpers";

const TV: Record<string, number> = {
  "Cyberpunk: Edgerunners": 105248, "Peaky Blinders": 60574, "Money Heist": 71446, Broadchurch: 1427, "HIS & HERS": 9001,
  "My Little Pony: Friendship Is Magic": 33765, "Stranger Things": 66732,
};
const MOVIES: Record<string, number> = { "Don't Look Up": 646380, "Spider-Man: Into the Spider-Verse": 324857 };
const NOW = 1_795_000_000;
const TOKEN = "fake-tmdb-token-for-tests";

function fakeTmdb() {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.replace(/^\/3\//, "");
    calls.push(path);
    if (path.startsWith("search/")) {
      const media = path.split("/")[1];
      const q = url.searchParams.get("query")!;
      const names = media === "tv" ? TV : MOVIES;
      const field = media === "tv" ? "name" : "title";
      const hits = Object.entries(names).filter(([n]) => norm(n).includes(norm(q))).map(([n, id]) => ({ id, [field]: n }));
      return Response.json({ results: [{ id: 1, [field]: `${q} (Decoy)` }, ...hits] });   // a non-exact decoy first
    }
    if (path.includes("/season/")) {
      const [, tid, , n] = path.split("/").map(Number);
      if (tid !== 60574) return Response.json({ episodes: [] });
      return Response.json({ episodes: Array.from({ length: 6 }, (_, i) => ({ episode_number: i + 1, name: `Episode ${i + 1}`,
        runtime: 58 + (i + 1) + n! * 10, still_path: `/s${n}${i + 1}.jpg` })) });
    }
    const [media, id] = path.split("/") as [string, string];
    const tid = Number(id);
    if (media === "tv") {
      const name = Object.entries(TV).find(([, i]) => i === tid)?.[0] ?? "Decoy";
      return Response.json({ id: tid, name, first_air_date: "2020-01-01", episode_run_time: [50, 60], genres: [{ name: "Drama" }, { name: "Crime" }],
        poster_path: "/p.jpg", number_of_seasons: 2, number_of_episodes: 16, origin_country: ["GB"] });
    }
    const name = Object.entries(MOVIES).find(([, i]) => i === tid)?.[0] ?? "Decoy";
    return Response.json({ id: tid, title: name, release_date: "2021-12-24", runtime: 138, genres: [{ name: "Comedy" }], poster_path: "/m.jpg" });
  });
  return calls;
}

const withToken = { ...env, TMDB_TOKEN: TOKEN };

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM catalog").run();
  await resetLimits();
});
afterEach(() => vi.restoreAllMocks());

describe("TMDB matching (same as the Python app)", () => {
  it("prefers the exact name over a decoy, and settles one-off titles", async () => {
    fakeTmdb();
    const r = await tmdbLookup(withToken, { shows: ["Money Heist", "Peaky Blinders"], movies: ["Don't Look Up"],
      unknown: ["Spider-Man: Into the Spider-Verse", "Peaky Blinders: Sick Puppy"] }, NOW);
    expect(r.titles[queryKey("tv", "Money Heist")]!.tmdb_id).toBe(71446);
    expect(r.resolutions["Spider-Man: Into the Spider-Verse"]).toEqual({ kind: "movie", show: null, episode: null });
    expect(r.resolutions["Peaky Blinders: Sick Puppy"]).toEqual({ kind: "episode", show: "Peaky Blinders", episode: "Sick Puppy" });
    expect(r.titles[queryKey("movie", "Don't Look Up")]).toMatchObject({ runtime_min: 138, genres: ["Comedy"], year: "2021" });
    expect(r.titles[queryKey("tv", "Money Heist")]).toMatchObject({ country: "GB", episodes: 16, runtime_min: 55 });
    expect(r.pending).toEqual({ shows: [], movies: [], unknown: [] });
  });

  it("fetches every episode and sets the show's typical length to their real average", async () => {
    fakeTmdb();
    const r = await tmdbLookup(withToken, { shows: ["Peaky Blinders"], movies: [], unknown: [] }, NOW);
    const eps = r.episodes["60574"]!;
    expect(eps).toHaveLength(12);
    expect(eps.find((e) => e[0] === 1 && e[1] === 6)).toEqual([1, 6, "Episode 6", 74, "/s16.jpg", null]);
    // 918 / 12 = 76.5, and like Python's round() a half goes to the even neighbour
    expect(r.titles[queryKey("tv", "Peaky Blinders")]!.runtime_min).toBe(76);
  });

  it("joins an arc name to its show", async () => {
    fakeTmdb();
    const r = await tmdbLookup(withToken, { shows: ["Peaky Blinders: Small Heath Arc"], movies: [], unknown: [] }, NOW);
    expect(r.parents["Peaky Blinders: Small Heath Arc"]).toEqual({ parent: "Peaky Blinders", season: "Small Heath Arc" });
    expect(r.episodes["60574"]).toHaveLength(12);
  });

  it("remembers everything for everyone, so asking again makes no TMDB calls", async () => {
    fakeTmdb();
    await tmdbLookup(withToken, { shows: ["Peaky Blinders", "Nothing Like This"], movies: ["Don't Look Up"], unknown: ["Spider-Man: Into the Spider-Verse"] }, NOW);
    vi.restoreAllMocks();
    const calls = fakeTmdb();
    const again = await tmdbLookup(withToken, { shows: ["Peaky Blinders", "Nothing Like This"], movies: ["Don't Look Up"],
      unknown: ["Spider-Man: Into the Spider-Verse"] }, NOW + 60);
    expect(calls).toEqual([]);
    // with no exact match the top search result is taken (as in the Python app), and remembered too
    expect(again.titles[queryKey("tv", "Nothing Like This")]).toMatchObject({ tmdb_id: 1 });
    expect(again.episodes["60574"]).toHaveLength(12);
  });

  it("hands back what didn't fit in one request's budget", async () => {
    fakeTmdb();
    const r = await tmdbLookup(withToken, { shows: ["Peaky Blinders", "Money Heist", "Broadchurch"], movies: ["Don't Look Up"], unknown: [] }, NOW, 5);
    expect(r.pending.shows.length + r.pending.movies.length).toBeGreaterThan(0);
    expect(r.pending.movies).toEqual(["Don't Look Up"]);
  });

  it("asks again once the catalog row is older than 30 days, and the daily clean-up drops it", async () => {
    fakeTmdb();
    await tmdbLookup(withToken, { shows: [], movies: ["Don't Look Up"], unknown: [] }, NOW);
    expect((await dailyCleanup(env, NOW + KEEP_SECONDS + 1)).catalog).toBeGreaterThan(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM catalog WHERE app = 'tmdb'").first("n")).toBe(0);
  });
});

describe("POST /api/catalog/tmdb", () => {
  it("needs a signed-in user and checks what's sent", async () => {
    const me = await signIn();
    const post = (body: unknown, who = me) => call("/api/catalog/tmdb", { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json" } }, who);
    expect((await call("/api/catalog/tmdb", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })).status).toBe(401);
    expect((await post({ shows: Array.from({ length: 11 }, (_, i) => `s${i}`) })).status).toBe(400);
    fakeTmdb();
    const res = await post({ movies: ["Don't Look Up"] });
    expect(res.status).toBe(200);
    expect((await res.json<{ titles: Record<string, unknown> }>()).titles[queryKey("movie", "Don't Look Up")]).toMatchObject({ tmdb_id: 646380 });
  });
});
