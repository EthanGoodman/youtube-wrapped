/** Prime Video in the browser: the same cases as the Python app's test_prime_video.py and test_prime_whose.py (made-up data). */
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { buildPrime, primeViews } from "../src/prime/build";
import { deviceKey, historyFile, readPrimeExport } from "../src/prime/importer";
import { cleanTitle, playbacks, readExport, showsIn, splitExportTitle, summarize } from "../src/prime/parser";
import { HistoryFile } from "../src/records";
import { zip } from "./zip-writer";

const none = () => false;

describe("reading Amazon's titles", () => {
  it("strips store extras from a movie's name", () => {
    expect(cleanTitle("Paper Comet (2013) (With Bonus Features)")).toBe("Paper Comet");
    expect(cleanTitle("Paper Comet (Extended Version)")).toBe("Paper Comet");
    expect(cleanTitle("Comet (Part 2)")).toBe("Comet (Part 2)");
    expect(cleanTitle("Paper Comet (2013) With Bonus Features")).toBe("Paper Comet");
    expect(cleanTitle("Paper Comet Extended Version")).toBe("Paper Comet");
    expect(cleanTitle("Space Saga (Episode VIII)")).toBe("Space Saga (Episode VIII)");
  });

  it.each([
    ["Pilot-The Boys - Season 1", ["episode", "The Boys", "Season 1", "Pilot"]],
    ["Herogasm-The Boys: Season 3", ["episode", "The Boys", "Season 3", "Herogasm"]],
    ["Bellwether, Pt. 2-Andor, Season 6", ["episode", "Andor", "Season 6", "Bellwether, Pt. 2"]],
    ["The Boys - Season 2", ["episode", "The Boys", "Season 2", null]],
    ["Spider-Man: Homecoming", ["movie", null, null, null]],
    ["Prisoners (2013) (With Bonus Features)", ["movie", null, null, null]],
  ])("reads %s on its own", (title, want) => {
    expect(splitExportTitle(title, none)).toEqual(want);
  });

  const shows = showsIn(["Seascape-Kitchen Nightmares", "Handlebar-Kitchen Nightmares", "Spider-Man", "Ant-Man", "Ms. Marvel-Man", "Spider-Man: Homecoming"]);
  it.each([
    ["Seascape-Kitchen Nightmares", ["episode", "Kitchen Nightmares", null, "Seascape"]],
    ["Spider-Man", ["movie", null, null, null]],   // "Man" is too short to be a show
    ["Spider-Man: Homecoming", ["movie", null, null, null]],
    ["Lake Life-Bosch: Legacy - S2", ["episode", "Bosch: Legacy", "Season 2", "Lake Life"]],
    ["The Giant-House of David, S1", ["episode", "House of David", "Season 1", "The Giant"]],
    ["Pilot-The Middle: The Complete First Season", ["episode", "The Middle", "Season 1", "Pilot"]],
    ["Episode 2-Dead Lucky - Series 1", ["episode", "Dead Lucky", "Season 1", "Episode 2"]],
    ["Episode One-A Very British Scandal", ["episode", "A Very British Scandal", null, "Episode One"]],
    ["ATOM EVE SPECIAL EPISODE-INVINCIBLE - ATOM EVE SPECIAL EPISODE", ["episode", "INVINCIBLE", null, "ATOM EVE SPECIAL EPISODE"]],
    ["In-Lawfully Yours", ["movie", null, null, null]],
  ])("reads %s with the account's shows in view", (title, want) => {
    expect(splitExportTitle(title, (n) => shows.has(n))).toEqual(want);
  });
});

const HEAD = "Title,Material Type Description,Playback Start Datetime (UTC),Seconds Viewed,Device Manufacturer Name,Device Model,Amazon Device Model Name,Operating System Name,City,ISP Name\n";
const row = (title: string, start: string, secs: number, maker: string, model: string, amazon = "Not available", os = "Tizen5.5", kind = "Full") =>
  `${title},${kind},${start}Z,${secs},${maker},${model},${amazon},${os},Springfield,Some ISP\n`;
const CSV = HEAD
  + row("Low Tide-Glass Harbor - Season 1", "2025-03-01T20:05:00", 2700, "Samsung", "UTU700D")
  + row("Undertow-Glass Harbor - Season 1", "2025-03-01T20:55:00", 2600, "Samsung", "UTU700D")
  + row("Paper Comet", "2025-03-05T20:00:00", 6000, "Samsung", "UTU700D")
  + row("Kitchen Wars", "2024-02-02T18:30:00", 5000, "Roku", "3960X", "Not available", "RokuOS")
  + row("Pilot-Bake Off - Season 2", "2024-02-03T18:30:00", 3000, "Amazon", "Not available", "AFTSSS", "Android9")
  + row("Paper Comet", "2024-02-01T19:00:00", 30, "Samsung", "UTU700D", "Not available", "Tizen5.5", "Trailer")   // trailers never count
  + row("Old Thing", "1970-01-01T00:00:00", 3000, "Samsung", "UTU700D");                                       // Amazon's unknown date

describe("whose viewing it is", () => {
  it("names devices plainly, with their top titles", () => {
    const s = summarize(readExport(CSV));
    expect(Object.fromEntries(s.devices.map((d) => [d.key, d.name]))).toEqual({ "Samsung UTU700D": "Samsung TV", "Roku 3960X": "Roku", "Amazon AFTSSS": "Fire TV" });
    const tv = s.devices.find((d) => d.key === "Samsung UTU700D")!;
    expect(tv.top).toEqual(["Paper Comet", "Glass Harbor"]);
    expect(tv.years).toEqual([2025, 2025]);
    expect(new Set(s.titles.map((t) => t.key))).toEqual(new Set(["show:glass harbor", "movie:paper comet", "movie:kitchen wars", "show:bake off"]));
  });

  it("keeps your devices minus the titles you untick, and nothing about devices or places", async () => {
    const plays = playbacks(readExport(CSV));
    expect(plays).toHaveLength(5);
    const h = HistoryFile.parse(await historyFile(plays, { devices: ["Samsung UTU700D", "Amazon AFTSSS"], skip: ["show:bake off"] }, "UTC", ["a".repeat(64)]));
    expect(h.plays).toHaveLength(3);
    expect(primeViews(h).map((v) => v.show ?? v.title)).toEqual(["Glass Harbor", "Glass Harbor", "Paper Comet"]);
    expect(h.prime_choice).toEqual({ skip: ["show:bake off"], device_keys: ["a".repeat(64)] });
    expect(JSON.stringify(h)).not.toMatch(/Samsung|UTU700D|AFTSSS|Springfield|ISP|Tizen/);
  });

  it("hashes a device with the person's key, the same every time", async () => {
    const k = new Uint8Array(32).fill(7);
    expect(await deviceKey(k, "Samsung UTU700D")).toBe(await deviceKey(k, "Samsung UTU700D"));
    expect(await deviceKey(k, "Samsung UTU700D")).not.toBe(await deviceKey(new Uint8Array(32).fill(8), "Samsung UTU700D"));
  });
});

describe("reading the export and building stats", () => {
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;
  beforeAll(async () => { SQL = await initSqlJs(); });

  it("finds Viewing History.csv in Amazon's .zip", async () => {
    const z = zip([{ name: "Your Prime Video Viewing Activity/Viewing History.csv", data: new TextEncoder().encode(CSV) },
      { name: "Your Prime Video Viewing Activity/Search History.csv", data: new TextEncoder().encode("Search Query\nsecret\n") }]);
    expect(await readPrimeExport(z)).toBe(CSV);
    await expect(readPrimeExport(zip([{ name: "a.csv", data: new TextEncoder().encode("x") }]))).rejects.toThrow(/no Viewing History.csv/);
  });

  it("builds shows and movies with exact times and Prime's own search links", async () => {
    const plays = playbacks(readExport(CSV));
    const h = await historyFile(plays, { devices: ["Samsung UTU700D", "Roku 3960X", "Amazon AFTSSS"], skip: [] }, "UTC", []);
    const db = buildPrime(SQL, h, { titles: {}, resolutions: {}, parents: {}, episodes: {} }, { timeZone: "UTC" });
    expect(db.value("SELECT COUNT(*) FROM watches")).toBe(5);
    expect(db.value("SELECT SUM(est_s) FROM watches")).toBe(2700 + 2600 + 6000 + 5000 + 3000);
    expect(db.value("SELECT url FROM creators WHERE creator_id = 'show:glass-harbor'")).toBe("https://www.primevideo.com/search/?phrase=Glass%20Harbor");
    expect(db.getMeta("extra_capabilities")).toBe("time_of_day");
  });
});
