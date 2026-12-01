/** Same cases as the Python app's backend/tests/test_netflix.py (parser part). */
import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/csv";
import { historyFile } from "../src/netflix/importer";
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
