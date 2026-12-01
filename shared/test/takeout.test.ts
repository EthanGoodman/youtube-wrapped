import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HistoryFile, SCHEMA_VERSION } from "../src/records";
import { classify, cleanText, epochOf, localDay, parseTakeout, videoIdFromUrl, withoutTracking } from "../src/youtube/takeout";

/** The same fake Takeout file the Python parser is tested with (backend/tests/test_parser.py). */
const FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL("../../backend/tests/fixtures/watch-history.json", import.meta.url)), "utf8"));
const NY = "America/New_York";
const parsed = parseTakeout(FIXTURE, NY);
const play = (id: string) => parsed.plays.find((p) => p.item_id === id)!;
const event = (id: string) => parsed.events.find((e) => e.item_id === id)!;

describe("YouTube Takeout parser (same expectations as the Python one)", () => {
  it("sorts every entry into the same kinds", () => {
    expect(parsed.counts).toEqual({
      video: 4, ad: 6, ad_impression: 1, ad_click: 1, unavailable: 1, survey: 2, post: 2, music: 1, other: 1,
    });
    expect(parsed.plays).toHaveLength(6);
    expect(parsed.events).toHaveLength(13);
  });

  it("keeps plays oldest first", () => {
    const times = parsed.plays.map((p) => p.started_at!);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(parsed.plays[0]!.item_id).toBe("ns5dln3dlr8");
  });

  it("records the export's title and channel for each video", () => {
    expect(parsed.labels.ns5dln3dlr8).toEqual({
      title: "MY BROTHER DISCARDS MY $20,000 FIFA 18 TEAM!!", creator_id: "UCjtLOfx1yt1NlnFIDyAX3Ug", creator: "W2S",
    });
  });

  it("reads timestamps without milliseconds, in the person's time zone", () => {
    expect(play("ns5dln3dlr8")).toMatchObject({ day: "2018-12-01", tz_offset_min: -300, started_at: 1543640638 });
  });

  it("gets daylight saving right", () => {
    const a = play("videoAAAA01");
    const b = play("videoBBBB01");
    expect([a.tz_offset_min, b.tz_offset_min]).toEqual([-300, -240]);
    expect(b.started_at! - a.started_at!).toBe(3600);
  });

  it("keeps the local day across midnight UTC", () => {
    expect(play("videoCCCC01").day).toBe("2024-03-11");
  });

  it("strips zero-width characters and keeps escapes", () => {
    expect(parsed.labels.videoBBBB01).toEqual({ title: "Hello World ｜ It's fine & good", creator_id: "UCchan000002", creator: "Chan Two" });
  });

  it("finds ads by Google's marker, not the title, and never counts them as plays", () => {
    expect(event("adbrand0001").kind).toBe("ad");
    expect(parsed.plays.some((p) => p.item_id === "adbrand0001")).toBe(false);
    expect(parsed.labels.adbrand0001).toEqual({ title: "The Best", creator_id: null, creator: null });
    expect(parsed.events.filter((e) => e.kind === "ad").map((e) => e.item_id)).toContain("preroll0001");
  });

  it("works out the advertiser the same way", () => {
    expect(event("adbrand0001").brand).toBe("BigShop");
    const ads = parsed.events.filter((e) => e.kind === "ad");
    expect(ads.find((e) => e.item_id === null && e.brand === "brand.example.org")).toBeDefined(); // landing page
    expect(ads.filter((e) => e.brand === null && e.item_id === null)).toHaveLength(1); // doubleclick is a tracker
    const click = parsed.events.find((e) => e.kind === "ad_click")!;
    expect(click.brand).toBe("shop.example.com");
    expect(click.title).toBe("https://shop.example.com/sale"); // tracking codes dropped
  });

  it("marks videos with no channel and YouTube Music plays", () => {
    expect(play("unavail0001").flags).toEqual(["unavailable"]);
    expect(parsed.labels.unavail0001).toEqual({ title: null, creator_id: null, creator: null });
    expect(play("musicvid001").flags).toEqual(["music"]);
    expect(parsed.labels.musicvid001!.creator).toBe("Test Artist - Topic");
  });

  it("drops repeated entries", () => {
    const twice = parseTakeout([...FIXTURE, ...FIXTURE], NY);
    expect(twice.plays).toEqual(parsed.plays);
    expect(twice.events).toEqual(parsed.events);
  });
});

describe("what the parser keeps (privacy)", () => {
  const file = { schema: SCHEMA_VERSION, app: "youtube", plays: parsed.plays, games: [], snapshots: [], achievements: [],
    events: parsed.events, labels: parsed.labels, prime_choice: null };

  it("produces exactly what the stored schema allows", () => {
    expect(HistoryFile.safeParse(file).success).toBe(true);
  });

  it("never keeps survey answers, post text, or anything outside the allowlist", () => {
    const text = JSON.stringify(file);
    for (const secret of ["How old are you", "18-24", "Answer: Good", "Community update", "Used Shorts creation tools",
      "activityControls", "Web & App Activity", "Watched at 7:29 AM", "UgkxTESTPOST000", "usg=abc", "utm_source"]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it("ignores fields Takeout might add in future", () => {
    const extra = [{ ...FIXTURE[17], email: "someone@example.test", location: { city: "Raleigh" } }];
    const out = parseTakeout(extra, NY);
    expect(JSON.stringify(out)).not.toMatch(/example\.test|Raleigh/);
  });

  it("refuses files that aren't a watch history", () => {
    expect(() => parseTakeout({ not: "a list" }, NY)).toThrow();
  });
});

describe("helpers", () => {
  it("read video ids like the Python app", () => {
    expect(videoIdFromUrl("https://www.youtube.com/watch?v=abc-_123XYZ")).toBe("abc-_123XYZ");
    expect(videoIdFromUrl("https://www.youtube.com/watch?v=abc&t=10")).toBe("abc");
    expect(videoIdFromUrl("https://www.youtube.com/watch?v=")).toBeNull();
    expect(videoIdFromUrl(null)).toBeNull();
  });

  it("clean text like the Python app", () => {
    expect(cleanText("a​b c ")).toBe("ab c");
    expect(cleanText("​")).toBeNull();
    expect(cleanText("reacts!￼ #shorts ￼")).toBe("reacts! #shorts");
  });

  it("compute timestamps exactly as Python's datetime.timestamp()", () => {
    expect(epochOf("2024-03-10T07:29:50.123Z")).toBe(1710055790.123);
    expect(epochOf("2024-03-10T07:29:50.123456Z")).toBe(1710055790.123456);
    expect(epochOf("2024-03-10T02:29:50-05:00")).toBe(1710055790);
  });

  it("know local days and offsets", () => {
    expect(localDay(1710055790, NY)).toEqual({ day: "2024-03-10", offsetMin: -240 });
    expect(localDay(1710055790, "Asia/Kolkata")).toEqual({ day: "2024-03-10", offsetMin: 330 });
  });

  it("drop click ids and tracking codes from ad landing pages", () => {
    expect(withoutTracking("https://shop.example.com/p/1?gclid=abc123&utm_source=yt#top")).toBe("https://shop.example.com/p/1");
    expect(withoutTracking("Some Shop")).toBe("Some Shop");
  });

  it("classify surveys, clicks and posts", () => {
    expect(classify({ title: "Answered survey question" })).toBe("survey");
    expect(classify({ title: "Visited https://x.example" })).toBe("ad_click");
    expect(classify({ title: "Viewed a post that is no longer available" })).toBe("post");
  });

  it("names an advertiser by the link's real host, not by text anywhere in the link", () => {
    const brandOf = (url: string) => parseTakeout([{ title: `Visited ${url}`, titleUrl: url, time: "2024-01-01T00:00:00Z",
      details: [{ name: "From Google Ads" }] }], "UTC").events[0]!.brand;
    expect(brandOf("https://shop.example/landing?via=youtube.com")).toBe("shop.example");
    expect(brandOf("https://youtube.com.evil.example/x")).toBe("youtube.com.evil.example");
    expect(brandOf("https://www.youtube.com/watch?v=abc")).toBeNull();
    expect(brandOf("https://www.google.com/url?q=https://www.brand.example/a")).toBe("brand.example");
    expect(brandOf("https://www.google.com/search?q=Brand+Name")).toBe("Brand Name");
    expect(brandOf("https://evil.example/google.com/search?q=x")).toBe("evil.example");
  });
});
