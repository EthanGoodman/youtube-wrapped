/** The games family: snapshots into dated play, lifetime totals, unlocks (made-up data; same rules as connectors/games.py). */
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { buildGames, snapshotDeltas } from "../src/games/build";
import { emptyGames, needDetails, withSnapshot, withUnlocks } from "../src/games/history";
import { GAME_LINKS } from "../src/games/links";
import { HistoryFile } from "../src/records";
import { StatsApi } from "../src/stats/api";
import PLATFORMS from "../src/generated/platforms.json";

const snaps = (o: Record<string, Record<string, number>>) => new Map(Object.entries(o).map(([d, g]) => [d, new Map(Object.entries(g))]));

describe("dating play from snapshots", () => {
  it("dates growth only between consecutive days; a gap or a drop isn't dated play", () => {
    expect(snapshotDeltas(snaps({
      "2026-11-01": { a: 100, b: 50 },
      "2026-11-02": { a: 130, b: 50, c: 10 },   // a +30 and new c +10: that day's play
      "2026-11-05": { a: 190, b: 40, c: 10 },   // a +60 across a gap: not dated; b dropped: no play
    }))).toEqual([["2026-11-02", "a", 30, true], ["2026-11-02", "c", 10, true], ["2026-11-05", "a", 60, false]]);
  });
});

describe("keeping the history", () => {
  it("replaces a day's snapshot, keeps playtime rows only, and lifetime totals and dates", () => {
    let h = emptyGames("steam");
    h = withSnapshot(h, "2026-11-01", [{ id: "1", minutes: 100, last_played: "2026-10-30" }, { id: "2", minutes: 0, last_played: null }]);
    h = withSnapshot(h, "2026-11-01", [{ id: "1", minutes: 120, last_played: "2026-11-01" }, { id: "2", minutes: 0, last_played: null }]);
    expect(h.snapshots).toEqual([{ app: "steam", game_id: "1", day: "2026-11-01", minutes: 120 }]);
    expect(h.games).toEqual([
      { app: "steam", game_id: "1", minutes_total: 120, last_played_date: "2026-11-01", acquired_date: null, first_played_date: null, plays: null },
      { app: "steam", game_id: "2", minutes_total: 0, last_played_date: null, acquired_date: null, first_played_date: null, plays: null }]);
    h = withUnlocks(h, "1", [{ api: "A", unlocked_at: 1_790_000_000 }]);
    h = withUnlocks(h, "1", [{ api: "A", unlocked_at: 1_790_000_000 }, { api: "B", unlocked_at: 1_790_100_000 }]);
    expect(h.achievements.map((a) => a.achievement_id)).toEqual(["A", "B"]);
    expect(() => HistoryFile.parse(h)).not.toThrow();
    expect(needDetails([{ id: "1", minutes: 120, last_played: null }, { id: "2", minutes: 0, last_played: null }, { id: "3", minutes: 5, last_played: null }],
      { 1: 120 }).map((g) => g.id)).toEqual(["3"]);
  });
});

describe("building and answering", () => {
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;
  beforeAll(async () => { SQL = await initSqlJs(); });

  it("puts lifetime hours before tracking in their own table, dated hours on their day, and answers the games pages", () => {
    let h = emptyGames("steam");
    h = withSnapshot(h, "2026-11-01", [{ id: "10", minutes: 600, last_played: "2026-10-20" }]);
    h = withSnapshot(h, "2026-11-02", [{ id: "10", minutes: 660, last_played: "2026-11-02" }]);
    h = withUnlocks(h, "10", [{ api: "WIN", unlocked_at: Date.UTC(2025, 5, 1, 3, 30) / 1000 }]);
    const db = buildGames(SQL, h, {
      games: { 10: { name: "Ten", genres: ["Action"] } },
      achievements: { 10: [{ api: "WIN", name: "Winner", desc: null, rarity: 12.5 }, { api: "ALL", name: "All", desc: null, rarity: 2 }] },
    }, { timeZone: "UTC", links: GAME_LINKS.steam });
    expect(db.tuples("SELECT local_date, est_s, est_method FROM watches")).toEqual([["2026-11-02", 3600, "snapshot"]]);
    expect(db.tuples("SELECT local_date, est_s FROM undated_watches")).toEqual([["2026-11-01", 36000]]);
    expect(db.value("SELECT thumb_small FROM items")).toBe("https://shared.steamstatic.com/store_item_assets/steam/apps/10/library_600x900.jpg");
    expect(db.getMeta("activity_years")).toBe("2025,2026");
    const ctx = { db, timeZone: "UTC", today: "2026-12-01", platform: { ...PLATFORMS.find((p) => p.id === "steam")! } };
    const api = new StatsApi();
    expect((api.handle(ctx, "/api/overview?range=all").body as { est_s: number }).est_s).toBe(39600);   // lifetime counts every hour
    const game = api.handle(ctx, "/api/games/game/game%3A10").body as { total: number; unlocked: number };
    expect([game.total, game.unlocked]).toEqual([2, 1]);
    const rec = api.handle(ctx, "/api/games/records?range=all").body as { latest_night: { name: string } };
    expect(rec.latest_night.name).toBe("Winner");
    expect((api.handle(ctx, "/api/meta").body as { years: number[] }).years).toEqual([2025, 2026]);
    const w = api.handle(ctx, "/api/wrapped/2025").body as { kind: string; unlocks: number; platform: string };
    expect(w).toMatchObject({ kind: "games", unlocks: 1, platform: "steam" });
    expect(api.handle({ ...ctx, platform: { ...PLATFORMS.find((p) => p.id === "netflix")! } }, "/api/games/timeline").status).toBe(404);
  });
});
