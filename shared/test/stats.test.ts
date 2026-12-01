import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import type { HistoryFile } from "../src/records";
import { StatsApi, type StatsContext } from "../src/stats/api";
import type { Db } from "../src/stats/db";
import { cmpStr, fixed, localIso, pyRound } from "../src/stats/py";
import { pickPersonality } from "../src/stats/wrapped";
import type { YouTubeVideo } from "../src/youtube/catalog";
import { buildYouTube } from "../src/youtube/build";
import { parseTakeout } from "../src/youtube/takeout";

const FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL("../../backend/tests/fixtures/watch-history.json", import.meta.url)), "utf8"));
const NY = "America/New_York";

function history(plays: HistoryFile["plays"], events: HistoryFile["events"] = [], labels: HistoryFile["labels"] = {}): HistoryFile {
  return { schema: 1, app: "youtube", plays, games: [], snapshots: [], achievements: [], events, labels, prime_choice: null };
}

const video = (over: Partial<YouTubeVideo>): YouTubeVideo => ({
  status: "ok", title: null, channel_id: null, channel_title: null, published_at: null, duration_raw: null, duration_s: null,
  live: "none", was_live: 0, category_id: null, tags: [], topics: [], thumb_small: null, thumb_large: null, view_count: null,
  like_count: null, embed_w: null, embed_h: null, ...over,
});

let SQL: Awaited<ReturnType<typeof initSqlJs>>;
beforeAll(async () => {
  SQL = await initSqlJs();
});

const platform = { id: "youtube", name: "YouTube", capabilities: ["ads"] };
const ctxOf = (db: Db, today = "2026-11-30"): StatsContext => ({ db, timeZone: NY, today, platform });

describe("Python behaviour the stats rely on", () => {
  it("rounds halves to even", () => {
    expect([0.5, 1.5, 2.5, -0.5, 2.675].map((x) => pyRound(x))).toEqual([0, 2, 2, -0, 3]);
    expect(pyRound(1.005, 2)).toBe(1);
    expect(pyRound(0.125, 2)).toBe(0.12);
    expect([pyRound(1.775, 2), pyRound(2.675, 2), pyRound(0.375, 2)]).toEqual([1.77, 2.67, 0.38]);   // Python: just-below values aren't ties
    expect([fixed(1.775, 2), fixed(2.675, 2), fixed(0.375, 2)]).toEqual(["1.77", "2.67", "0.38"]);
  });

  it("formats like f-strings", () => {
    expect([fixed(0.5, 0), fixed(1.5, 0), fixed(2.5, 0), fixed(42.123, 1), fixed(0.125, 2)]).toEqual(["0", "2", "2", "42.1", "0.12"]);
  });

  it("orders strings by code point", () => {
    expect(["b", "a", "Z", "é", "😀", "￿"].sort(cmpStr)).toEqual(["Z", "a", "b", "é", "￿", "😀"]);
  });

  it("writes times like datetime.isoformat()", () => {
    expect(localIso(1543640638, -300)).toBe("2018-12-01T00:03:58-05:00");
    expect(localIso(1543640638.123, -300)).toBe("2018-12-01T00:03:58.123000-05:00");
    expect(localIso(1543640638, 330)).toBe("2018-12-01T10:33:58+05:30");
  });
});

describe("building from a history file", () => {
  it("turns every play into one watch, ads into entries, and fills items and creators", () => {
    const t = parseTakeout(FIXTURE, NY);
    const db = buildYouTube(SQL, history(t.plays, t.events, t.labels), { videos: {}, channels: {}, categories: {} });
    expect(db.value("SELECT COUNT(*) FROM watches")).toBe(t.plays.length);
    expect(db.value("SELECT COUNT(*) FROM entries")).toBe(t.plays.length + t.events.length);
    expect(db.value("SELECT title FROM items WHERE item_id = 'ns5dln3dlr8'")).toBe("MY BROTHER DISCARDS MY $20,000 FIFA 18 TEAM!!");
    expect(db.value("SELECT title FROM creators WHERE creator_id = 'UCjtLOfx1yt1NlnFIDyAX3Ug'")).toBe("W2S");
    expect(db.value("SELECT status FROM items WHERE item_id = 'ns5dln3dlr8'")).toBe("unknown");
  });

  it("dates a delayed log by its pre-roll ad, in the ad's local time", () => {
    const H = 3600;
    const adAt = 1710041400; // 2024-03-10 03:30Z = 22:30 EST on Mar 9
    const db = buildYouTube(SQL, history(
      [{ app: "youtube", item_id: "vid1", day: "2024-03-10", started_at: adAt + 6 * H + 5, tz_offset_min: -240, duration_s: null, flags: [] }],
      [{ app: "youtube", kind: "ad", item_id: null, day: "2024-03-09", started_at: adAt, tz_offset_min: -300, brand: null, title: null }],
    ), { videos: { vid1: video({ title: "Rain", duration_s: 36000 }) }, channels: {}, categories: {} });
    const r = db.oneRow("SELECT * FROM watches")!;
    expect([r.local_date, r.local_hour, r.month, r.year, r.delayed_fix, r.is_background]).toEqual(["2024-03-09", 22, "2024-03", 2024, 1, 1]);
  });

  it("uses the catalog for titles, Shorts, genres and tags", () => {
    const play = (id: string, at: number) => ({ app: "youtube" as const, item_id: id, day: "2024-05-01", started_at: at, tz_offset_min: -240,
      duration_s: null, flags: [] as [] });
    const db = buildYouTube(SQL, history([play("a", 1714550400), play("b", 1714550500), play("c", 1714550600)], [],
      { a: { title: null, creator_id: "UCx", creator: null } }), {
      videos: {
        a: video({ title: "A", duration_s: 40, embed_w: 9, embed_h: 16, topics: ["Music"], tags: ["Tag One", "x"], category_id: "10" }),
        b: video({ title: "B", duration_s: 600, topics: ["Music"], tags: ["tag one"] }),
        c: video({ status: "missing" }),
      },
      channels: { UCx: { status: "ok", title: "Chan X", handle: "@x", avatar_url: null, subscriber_count: 3, video_count: 1,
        country: null, created_at: null, topics: [] } },
      categories: { 10: "Music" },
    });
    expect(db.tuples("SELECT video_id, bucket FROM watches ORDER BY start_epoch")).toEqual([["a", "short"], ["b", "long"], ["c", "long"]]);
    expect(db.value("SELECT title FROM creators WHERE creator_id = 'UCx'")).toBe("Chan X");
    expect(db.tuples("SELECT item_id, genre FROM item_genres ORDER BY 1")).toEqual([["a", "Music"], ["b", "Music"]]);
    expect(db.tuples("SELECT item_id, tag FROM item_tags ORDER BY 1")).toEqual([["a", "tag one"], ["b", "tag one"]]);
    expect(db.value("SELECT status FROM items WHERE item_id = 'c'")).toBe("missing");
  });

  it("refuses another app's file", () => {
    expect(() => buildYouTube(SQL, { ...history([]), app: "netflix" }, { videos: {}, channels: {}, categories: {} })).toThrow();
  });
});

describe("the stats API", () => {
  let api: StatsApi;
  let ctx: StatsContext;
  beforeAll(() => {
    const t = parseTakeout(FIXTURE, NY);
    ctx = ctxOf(buildYouTube(SQL, history(t.plays, t.events, t.labels), { videos: {}, channels: {}, categories: {} }, { builtAt: "1" }));
    api = new StatsApi();
  });

  it("answers the same shapes as the Python routes", () => {
    const ov = api.handle(ctx, "/api/overview");
    expect(ov.status).toBe(200);
    expect(ov.body).toMatchObject({ videos: 6, range: { label: "All time" } });
    const top = api.handle(ctx, "/api/top/channels?metric=time").body as { metric: string; items: { key: string; rank: number }[] };
    expect(top.metric).toBe("time");
    expect(top.items[0]!.rank).toBe(1);
    expect((api.handle(ctx, "/api/patterns/clock").body as { data: unknown[] }).data).toHaveLength(24);
    expect(api.handle(ctx, "/api/ads").body).toMatchObject({ ads: 6, clicks: 1, homepage_impressions: 1 });
    expect(api.handle(ctx, "/api/meta").body).toMatchObject({ watches: 6, timezone: NY, has_search: false });
    expect(api.handle(ctx, "/api/video/ns5dln3dlr8").body).toMatchObject({ watch_count: 1 });
  });

  it("refuses bad input like the Python app", () => {
    expect(api.handle(ctx, "/api/overview?range=nope")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/overview?metric=views")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/overview?buckets=long,bogus")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/overview?range=custom&start=2024-02-30&end=2024-03-01")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/year/1800")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/recent?limit=abc")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/wrapped/2024?mode=everything")).toMatchObject({ status: 400 });
    expect(api.handle(ctx, "/api/top/everything")).toMatchObject({ status: 404 });
    expect(api.handle(ctx, "/api/channel/nobody")).toMatchObject({ status: 404 });
    expect(api.handle(ctx, "/api/nothing")).toMatchObject({ status: 404 });
    expect(api.handle({ ...ctx, platform: { ...platform, capabilities: [] } }, "/api/ads?range=2018")).toMatchObject({ status: 404 });
  });

  it("keeps each app's answers apart", () => {
    const t = parseTakeout(FIXTURE, NY);
    const other = buildYouTube(SQL, history(t.plays.slice(0, 2), [], t.labels), { videos: {}, channels: {}, categories: {} }, { builtAt: "1" });
    const a = api.handle(ctx, "/api/overview").body as { videos: number };
    const b = api.handle({ ...ctx, db: other }, "/api/overview").body as { videos: number };
    expect(a.videos).not.toBe(b.videos);
  });

  it("caches answers until the database is rebuilt", () => {
    const a = api.handle(ctx, "/api/overview?range=2018");
    expect(api.handle(ctx, "/api/overview?range=2018").body).toBe(a.body);
    ctx.db.setMeta("built_at", "2");
    expect(api.handle(ctx, "/api/overview?range=2018").body).not.toBe(a.body);
  });
});

describe("personalities", () => {
  const cfg = { personality: [
    { id: "owl", name: "Night Owl", metric: "night_share", threshold: 0.2, reason: "{pct} of your videos after midnight" },
    { id: "gamer", name: "Gamer", metric: "gaming_share", threshold: 0.3 },
  ] };

  it("pick the strongest one past its threshold", () => {
    const p = pickPersonality({ night_share: 0.25, gaming_share: 0.33 }, cfg);
    expect(p).toMatchObject({ id: "owl", reason: "25% of your videos after midnight", score: 1.25 });
    expect(p.also).toEqual([{ id: "gamer", name: "Gamer", emoji: "", score: 1.1 }]);
  });

  it("fall back when none qualifies", () => {
    expect(pickPersonality({ night_share: 0.01 }, cfg)).toMatchObject({ id: "all_rounder", metric: null });
  });
});
