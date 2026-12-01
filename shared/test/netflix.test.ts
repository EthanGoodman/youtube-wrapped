/** Same cases as the Python app's backend/tests/test_netflix.py (parser part). */
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { parseCsv } from "../src/csv";
import { buildNetflix, pyQuote } from "../src/netflix/build";
import { historyFile } from "../src/netflix/importer";
import { queryKey } from "../src/netflix/tmdb";
import { StatsApi } from "../src/stats/api";
import { dateOrder, detectFormat, NetflixFileError, parseDate, parseFiles, parseHms, profilesIn, splitTitles } from "../src/netflix/parser";
import { HistoryFile } from "../src/records";

const NY = "America/New_York";

const QUICK = `Title,Date
"Cyberpunk: Edgerunners: Stronger","11/5/26"
"Cyberpunk: Edgerunners: Girl on Fire","11/4/26"
"Peaky Blinders: Season 2: Episode 1","9/11/26"
"Peaky Blinders: Season 1: Episode 6","9/10/26"
"Money Heist: Part 5: Pillow Talk","8/26/26"
"Don't Look Up","8/27/26"
"Spider-Man: Into the Spider-Verse","6/25/26"
"Broadchurch: Episode 3","6/16/26"
"HIS & HERS: Limited Series: Episode 6","2/17/26"
"My Little Pony: Friendship Is Magic: Season 1: Friendship Is Magic: Part 2","11/26/25"
"Stranger Things: Stranger Things 2: Chapter One: MADMAX","11/22/25"
"Stranger Things: Chapter Two: The Weirdo on Maple Street","11/20/25"
"Stranger Things: Chapter One: The Vanishing of Will Byers","11/20/25"
`;

const FULL = `Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type,Bookmark,Latest Bookmark,Country
Ethan,2026-03-02 03:10:00,00:44:10,,The Walking Dead: Season 4: Infected,,Samsung TV,00:44:10,00:44:10,US (United States)
Ethan,2026-03-02 02:20:00,00:02:19,Autoplayed: user action: None;,The Walking Dead: Season 4 (Trailer),TRAILER,Samsung TV,00:02:19,00:02:19,US (United States)
Ethan,2026-03-02 02:23:00,00:45:00,,The Walking Dead: Season 4: 30 Days Without an Accident,,Samsung TV,00:45:00,00:45:00,US (United States)
Ethan,2026-03-05 01:00:00,01:50:00,,Ex Machina,,iPhone,01:50:00,01:50:00,US (United States)
Mom,2026-03-03 20:00:00,00:30:00,,Bridgerton: Season 1: Diamond of the First Water,,Chrome PC,00:30:00,00:30:00,US (United States)
`;

describe("reading CSV like Python's csv module", () => {
  it("handles quotes, doubled quotes, commas and line breaks inside quotes", () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\r\nx,y,z,w')).toEqual([["a", "b, c", 'say "hi"', "two\nlines"], ["x", "y", "z", "w"]]);
  });
});

describe("Netflix files", () => {
  it("are told apart by their columns", () => {
    expect(detectFormat(["Title", "Date"])).toBe("simple");
    expect(detectFormat(["Profile Name", "Start Time", "Duration", "Title"])).toBe("full");
    expect(() => detectFormat(["foo", "bar"])).toThrow(NetflixFileError);
  });

  it("read dates in the account's locale", () => {
    expect(dateOrder(["11/5/26", "9/11/26"])).toBe("mdy");
    expect(dateOrder(["25/12/2025", "3/1/2026"])).toBe("dmy");
    expect(dateOrder(["2026-01-05"])).toBe("iso");
    expect(parseDate("11/5/26", "mdy")).toBe("2026-11-05");
    expect(parseDate("25/12/2025", "dmy")).toBe("2025-12-25");
    expect(parseDate("2026-01-05", "iso")).toBe("2026-01-05");
    expect(() => parseDate("2/30/26", "mdy")).toThrow(NetflixFileError);
  });

  it("read durations", () => {
    expect([parseHms("00:44:10"), parseHms("01:50:00"), parseHms(""), parseHms("abc")]).toEqual([2650, 6600, null, null]);
  });
});

describe("splitting titles into show, season and episode", () => {
  const s = splitTitles(QUICK.split("\n").slice(1).filter(Boolean).map((l) => l.split('","')[0]!.replace(/^"/, "")));
  it("follows the same rules as the Python app", () => {
    expect(s.get("Cyberpunk: Edgerunners: Stronger")).toEqual(["Cyberpunk: Edgerunners", null, "Stronger", "episode"]);
    expect(s.get("Peaky Blinders: Season 2: Episode 1")).toEqual(["Peaky Blinders", "Season 2", "Episode 1", "episode"]);
    expect(s.get("Money Heist: Part 5: Pillow Talk")).toEqual(["Money Heist", "Part 5", "Pillow Talk", "episode"]);
    expect(s.get("HIS & HERS: Limited Series: Episode 6")!.slice(0, 2)).toEqual(["HIS & HERS", "Limited Series"]);
    expect(s.get("My Little Pony: Friendship Is Magic: Season 1: Friendship Is Magic: Part 2"))
      .toEqual(["My Little Pony: Friendship Is Magic", "Season 1", "Friendship Is Magic: Part 2", "episode"]);
    expect(s.get("Stranger Things: Stranger Things 2: Chapter One: MADMAX")).toEqual(["Stranger Things", "Stranger Things 2", "Chapter One: MADMAX", "episode"]);
    expect(s.get("Stranger Things: Chapter One: The Vanishing of Will Byers"))
      .toEqual(["Stranger Things", null, "Chapter One: The Vanishing of Will Byers", "episode"]);
    expect(s.get("Broadchurch: Episode 3")).toEqual(["Broadchurch", null, "Episode 3", "episode"]);
    expect(s.get("Don't Look Up")).toEqual([null, null, null, "movie"]);
    expect(s.get("Spider-Man: Into the Spider-Verse")).toEqual([null, null, null, "unknown"]);
  });
});

describe("parsing", () => {
  it("reads the quick download oldest first, keeping the file's order within a day", () => {
    const { format, views } = parseFiles([QUICK], NY);
    expect(format).toBe("simple");
    expect(views).toHaveLength(13);
    expect(views[0]!.title).toBe("Stranger Things: Chapter One: The Vanishing of Will Byers");
    expect(views[1]!.title).toBe("Stranger Things: Chapter Two: The Weirdo on Maple Street");
    expect(views.at(-1)!.local_date).toBe("2026-11-05");
    expect(views.every((v) => v.started_at === null && v.duration_s === null)).toBe(true);
  });

  it("reads the full export for one profile, in local time, flagging trailers", () => {
    const { format, views } = parseFiles([FULL], NY, "Ethan");
    expect(format).toBe("full");
    expect(views).toHaveLength(4);
    expect(views.find((v) => v.supplemental)).toMatchObject({ supplemental: "TRAILER", duration_s: 139 });
    expect(views.find((v) => v.title === "Ex Machina")).toMatchObject({ kind: "movie", duration_s: 6600, local_date: "2026-03-04", tz_offset_min: -300 });
    expect(profilesIn(FULL)).toEqual(["Ethan", "Mom"]);
  });

  it("merges two accounts, counting a viewing in both once", () => {
    const other = 'Title,Date\n"Stranger Things: Chapter Three: Holly, Jolly","11/21/25"\n"Don\'t Look Up","8/27/26"\n"Heroes: Season 1: Genesis","1/2/17"\n';
    const { views, duplicates } = parseFiles([QUICK, other], NY);
    expect(views).toHaveLength(15);
    expect(duplicates).toBe(1);
    expect(views.map((v) => v.local_date)).toEqual(views.map((v) => v.local_date).sort());
    expect(views.filter((v) => v.show === "Stranger Things")).toHaveLength(4);
  });

  it("names nameless episodes 'Unknown show'", () => {
    const { views } = parseFiles(['Title,Date\n": Episode 5","3/20/26"\n": Episode 5","3/1/26"\n'], NY);
    expect(views.map((v) => v.show)).toEqual(["Unknown show", "Unknown show"]);
  });
});

describe("the stored history file", () => {
  it("keeps only real viewing: titles, days, and times and lengths when the export has them", async () => {
    const { views } = parseFiles([FULL], NY, "Ethan");
    const h = await historyFile(views);
    expect(HistoryFile.safeParse(h).success).toBe(true);
    expect(h.plays).toHaveLength(3);                                  // the trailer isn't kept
    const text = JSON.stringify(h);
    for (const never of ["Ethan", "Mom", "Samsung", "iPhone", "United States", "TRAILER", "Autoplayed"]) expect(text).not.toContain(never);
    expect(Object.values(h.labels).map((l) => l.title).sort()).toEqual(["Ex Machina", "The Walking Dead: Season 4: 30 Days Without an Accident",
      "The Walking Dead: Season 4: Infected"]);
    expect(h.plays[0]).toMatchObject({ app: "netflix", day: "2026-03-01", tz_offset_min: -300, duration_s: 2700 });
  });

  it("gives the same title the same id, and different titles different ids", async () => {
    const h = await historyFile(parseFiles([QUICK, QUICK], NY).views);
    const ids = new Set(h.plays.map((p) => p.item_id));
    expect(ids.size).toBe(13);
    expect(h.plays).toHaveLength(13);
  });
});

const NO_TMDB = { titles: {}, resolutions: {}, parents: {}, episodes: {} };
let SQL: Awaited<ReturnType<typeof initSqlJs>>;
beforeAll(async () => {
  SQL = await initSqlJs();
});
const build = async (texts: string[], tmdb = NO_TMDB, profile: string | null = null, fallback = {}) =>
  buildNetflix(SQL, await historyFile(parseFiles(texts, NY, profile).views), tmdb, { timeZone: NY, ...fallback });

describe("building the stats (same as the Python app's build)", () => {
  it("quick download: shows, movies, estimated lengths, one session per day", async () => {
    const db = await build([QUICK], NO_TMDB, null, { fallbackEpisodeMin: 40, fallbackMovieMin: 100 });
    expect(db.value("SELECT COUNT(*) FROM watches")).toBe(13);
    const shows = new Map(db.tuples("SELECT c.title, COUNT(*) FROM watches w JOIN creators c ON c.creator_id = w.channel_id GROUP BY 1").map(([t, n]) => [t, n] as const));
    expect([shows.get("Stranger Things"), shows.get("Cyberpunk: Edgerunners"), shows.get("Peaky Blinders")]).toEqual([3, 2, 2]);
    expect(db.value("SELECT COUNT(*) FROM watches WHERE channel_id IS NULL")).toBe(2);
    expect(Object.fromEntries(db.tuples("SELECT kind, MIN(est_s) FROM watches GROUP BY kind"))).toEqual({ episode: 2400, movie: 6000 });
    expect(db.value("SELECT COUNT(DISTINCT session_id) FROM watches")).toBe(db.value("SELECT COUNT(DISTINCT local_date) FROM watches"));
    expect(db.getMeta("extra_capabilities")).toBe("estimated_time");
  });

  it("full export: exact lengths, real sessions, local hours", async () => {
    const db = await build([FULL], NO_TMDB, "Ethan");
    const rows = db.tuples("SELECT est_s, est_method, session_id, local_hour FROM watches ORDER BY start_epoch");
    expect(rows.map((r) => r[0])).toEqual([2700, 2650, 6600]);
    expect(new Set(rows.map((r) => r[1]))).toEqual(new Set(["exact"]));
    expect(rows.map((r) => r[2])).toEqual([1, 1, 2]);   // 02:23 + 45 min ends 03:08; the next starts 03:10
    expect(rows[0]![3]).toBe(21);                         // 02:23 UTC = 21:23 EST
    expect(db.getMeta("extra_capabilities")).toBe("time_of_day");
  });

  it("uses TMDB: runtimes, posters, episode stills, one-offs settled, arcs joined to their show", async () => {
    const show = { media_type: "tv" as const, tmdb_id: 60574, name: "Peaky Blinders", year: "2013", poster_path: "/p.jpg", backdrop_path: "/b.jpg",
      genres: ["Drama", "Crime"], overview: "Birmingham.", runtime_min: 58, seasons: 2, episodes: 12, first_air_date: "2013-09-12", country: "GB" };
    const movie = { ...show, media_type: "movie" as const, tmdb_id: 646380, name: "Don't Look Up", genres: ["Comedy"], runtime_min: 138, seasons: null, episodes: null };
    const tmdb = {
      titles: { [queryKey("tv", "Peaky Blinders")]: show, [queryKey("movie", "Don't Look Up")]: movie },
      resolutions: { "Peaky Blinders: Sick Puppy": { kind: "episode" as const, show: "Peaky Blinders", episode: "Sick Puppy" } },
      parents: { "Peaky Blinders: Small Heath Arc": { parent: "Peaky Blinders", season: "Small Heath Arc" } },
      episodes: { "60574": [[1, 6, "Episode 6", 74, "/s16.jpg", "2013-10-17"], [2, 1, "Episode 1", 79, null, "2014-10-02"]] as [number, number, string, number, string | null, string][] },
    };
    const text = `Title,Date
"Peaky Blinders: Season 1: Episode 6","2/1/26"
"Peaky Blinders: Sick Puppy","2/2/26"
"Peaky Blinders: Small Heath Arc: Episode 1","2/3/26"
"Peaky Blinders: Small Heath Arc: Episode 2","2/4/26"
"Don't Look Up","2/5/26"
`;
    const db = await build([text], tmdb);
    expect(Object.fromEntries(db.tuples("SELECT video_id, est_s FROM watches"))).toMatchObject({
      "ep:peaky-blinders|season-1|episode-6": 74 * 60, "mv:don-t-look-up": 138 * 60 });
    expect(db.value("SELECT thumb_small FROM items WHERE item_id = 'ep:peaky-blinders|season-1|episode-6'")).toBe("https://image.tmdb.org/t/p/w300/s16.jpg");
    expect(db.tuples("SELECT DISTINCT title FROM creators")).toEqual([["Peaky Blinders"]]);
    expect(db.value("SELECT COUNT(*) FROM items WHERE json_extract(extra, '$.season') = 'Small Heath Arc'")).toBe(2);
    expect(db.value("SELECT COUNT(*) FROM catalog_episodes WHERE creator_id = 'show:peaky-blinders'")).toBe(2);
    expect(db.value("SELECT url FROM creators")).toBe("https://www.netflix.com/search?q=Peaky%20Blinders");
  });

  it("answers the show stats through the API", async () => {
    const db = await build([QUICK]);
    const api = new StatsApi();
    const ctx = { db, timeZone: NY, today: "2026-12-01", platform: { id: "netflix", name: "Netflix", capabilities: ["genres", "series"] } };
    expect(api.handle(ctx, "/api/shows/progress").body).toMatchObject({ data: { summary: { finished: 0 } } });
    expect(api.handle(ctx, "/api/meta").body).toMatchObject({ platform: { capabilities: ["estimated_time", "genres", "series"] } });
    expect(api.handle(ctx, "/api/show/show%3Astranger-things").status).toBe(200);
    expect(api.handle(ctx, "/api/shows/nope").status).toBe(404);
    expect(api.handle({ ...ctx, platform: { ...ctx.platform, capabilities: [] } }, "/api/shows/progress").status).toBe(404);
  });

  it("quotes search links like Python", () => {
    expect(pyQuote("Don't Look Up: Part 2/3 & ü")).toBe("Don%27t%20Look%20Up%3A%20Part%202/3%20%26%20%C3%BC");
  });
});
