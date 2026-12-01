/** Reading Netflix's files in the browser, and looking the titles up on TMDB through the Worker in batches. */
import { describe, expect, it } from "vitest";
import { viewsOf } from "../src/netflix/build";
import { historyFile, readNetflixFiles } from "../src/netflix/importer";
import { batches, lookupTmdb, tmdbRequest } from "../src/netflix/lookup";
import { parseFiles } from "../src/netflix/parser";
import { TMDB_BATCH, type TmdbLookup, type TmdbRequest } from "../src/netflix/tmdb";
import { ZipRejected } from "../src/zip";
import { zip } from "./zip-writer";

const text = (s: string) => new TextEncoder().encode(s);
const QUICK = `Title,Date
"Peaky Blinders: Season 1: Episode 6","9/10/26"
"Peaky Blinders: Season 1: Episode 5","9/9/26"
"Don't Look Up","8/27/26"
"Spider-Man: Into the Spider-Verse","6/25/26"
": Episode 5","6/20/26"
`;
const FULL = `Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type,Bookmark,Latest Bookmark,Country
Ethan,2026-03-02 03:10:00,00:44:10,,The Walking Dead: Season 4: Infected,,Samsung TV,00:44:10,00:44:10,US (United States)
`;

describe("reading Netflix's files", () => {
  it("takes ViewingActivity.csv out of the full export's .zip, and CSVs as they are", async () => {
    const z = zip([{ name: "CONTENT_INTERACTION/ViewingActivity.csv", data: text(FULL) }, { name: "README.txt", data: text("hi") }]);
    const texts = await readNetflixFiles([z, new Blob([QUICK])]);
    expect(texts).toEqual([FULL, QUICK]);
  });

  it("drops the byte-order mark Excel leaves", async () => {
    const [t] = await readNetflixFiles([new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), text(QUICK)])]);
    expect(t).toBe(QUICK);
  });

  it("refuses a .zip without the viewing history, and no files at all", async () => {
    await expect(readNetflixFiles([zip([{ name: "a.txt", data: text("x") }])])).rejects.toThrow(/no ViewingActivity.csv/);
    await expect(readNetflixFiles([])).rejects.toThrow(ZipRejected);
  });
});

describe("what to look up", () => {
  it("asks for shows, movies and one-off titles, never the unknown show", async () => {
    const h = await historyFile(parseFiles([QUICK], "America/New_York").views);
    const req = tmdbRequest(viewsOf(h));
    expect(req.shows).toEqual(["Peaky Blinders"]);
    expect(req.movies).toEqual(["Don't Look Up"]);
    expect(req.unknown).toEqual(["Spider-Man: Into the Spider-Verse"]);
  });

  it("cuts a request into batches the Worker accepts, one-offs first", () => {
    const names = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const b = batches({ shows: names(25, "s"), movies: names(41, "m"), unknown: names(3, "u") });
    expect(b.map((x) => [x.unknown.length, x.shows.length, x.movies.length])).toEqual([[3, 0, 0], [0, 10, 0], [0, 10, 0], [0, 5, 0], [0, 0, 40], [0, 0, 1]]);
    for (const x of b) expect(x.shows.length <= TMDB_BATCH.shows && x.movies.length <= TMDB_BATCH.movies && x.unknown.length <= TMDB_BATCH.unknown).toBe(true);
  });
});

const answer = (req: TmdbRequest, pending: Partial<TmdbRequest> = {}): TmdbLookup => {
  const titles: TmdbLookup["titles"] = {};
  const skip = new Set([...(pending.shows ?? []), ...(pending.movies ?? [])]);
  for (const s of req.shows) if (!skip.has(s)) titles[`tv|${s}`] = null;
  for (const m of req.movies) if (!skip.has(m)) titles[`movie|${m}`] = null;
  return { titles, resolutions: {}, parents: {}, episodes: {}, pending: { shows: [], movies: [], unknown: [], ...pending } };
};
const noSleep = async () => {};

describe("looking titles up", () => {
  it("asks again for what a request handed back, until everything is answered", async () => {
    const asked: TmdbRequest[] = [];
    const post = async (b: TmdbRequest) => {
      asked.push(b);
      // the first request's budget runs out after one show
      return asked.length === 1 ? answer(b, { shows: b.shows.slice(1) }) : answer(b);
    };
    const progress: number[] = [];
    const out = await lookupTmdb({ shows: ["a", "b", "c"], movies: [], unknown: [] }, post, { onProgress: (d) => progress.push(d), sleep: noSleep });
    expect(Object.keys(out.titles).sort()).toEqual(["tv|a", "tv|b", "tv|c"]);
    expect(asked.map((b) => b.shows)).toEqual([["a", "b", "c"], ["b", "c"]]);
    expect(progress).toEqual([1, 3]);
    expect(out.pending).toEqual({ shows: [], movies: [], unknown: [] });
  });

  it("leaves names pending when the server keeps handing them back", async () => {
    let calls = 0;
    const post = async (b: TmdbRequest) => (calls++, answer(b, { movies: b.movies }));
    const out = await lookupTmdb({ shows: [], movies: ["x"], unknown: [] }, post, { stalls: 3, sleep: noSleep });
    expect(calls).toBe(3);
    expect(out.pending.movies).toEqual(["x"]);
  });

  it("tries a temporary failure again, and gives up on a real one", async () => {
    let calls = 0;
    const flaky = async (b: TmdbRequest) => {
      if (++calls < 3) throw Object.assign(new Error("busy"), { status: 503 });
      return answer(b);
    };
    expect(Object.keys((await lookupTmdb({ shows: ["a"], movies: [], unknown: [] }, flaky, { sleep: noSleep })).titles)).toEqual(["tv|a"]);
    const broken = async () => { throw Object.assign(new Error("nope"), { status: 400 }); };
    await expect(lookupTmdb({ shows: ["a"], movies: [], unknown: [] }, broken, { sleep: noSleep })).rejects.toThrow("nope");
  });
});
