import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getHistory } from "../src/history";
import { nextNightly, nightlySteam, syncSteam } from "../src/steam/sync";
import { gamesCatalog } from "../src/routes/games";
import { timeZoneOr } from "../src/routes/steam";
import { call, signIn, type SignedIn } from "./helpers";

const STEAM_ID = "76561197960287930";
const DAY1 = Date.UTC(2026, 10, 25, 20, 0) / 1000;   // 15:00 in New York
const NY = "America/New_York";

interface FakeOpts { minutes?: Record<number, number>; private?: boolean; hiddenAchievements?: boolean; signInValid?: boolean }

/** A fake Steam: the Web API, the store and OpenID's check. Records every URL. */
function fakeSteam(opts: FakeOpts = {}) {
  const calls: URL[] = [];
  const minutes = opts.minutes ?? { 10: 120, 20: 0, 30: 45 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url);
    if (url.host === "steamcommunity.com") {
      const body = String(init?.body ?? "");
      return new Response(`ns:http://specs.openid.net/auth/2.0\nis_valid:${opts.signInValid === false ? "false" : "true"}\n`,
        { status: body.includes("check_authentication") ? 200 : 400 });
    }
    if (url.pathname.includes("GetOwnedGames")) {
      if (opts.private) return Response.json({ response: {} });
      return Response.json({ response: { games: Object.entries(minutes).map(([id, m]) => ({ appid: Number(id), name: `Game ${id}`,
        playtime_forever: m, rtime_last_played: m ? DAY1 - 86400 : 0 })) } });
    }
    if (url.pathname.includes("GetPlayerAchievements")) {
      if (opts.hiddenAchievements) return Response.json({ playerstats: { error: "Profile is not public" } }, { status: 403 });
      return Response.json({ playerstats: { achievements: [
        { apiname: "WIN", name: "Winner", description: "Win once", achieved: 1, unlocktime: DAY1 - 3600 },
        { apiname: "ALL", name: "Everything", description: "Do it all", achieved: 0, unlocktime: 0 }] } });
    }
    if (url.pathname.includes("GetGlobalAchievementPercentages")) {
      return Response.json({ achievementpercentages: { achievements: [{ name: "WIN", percent: "54.321" }, { name: "ALL", percent: 1.5 }] } });
    }
    if (url.host === "store.steampowered.com") return Response.json({ [url.searchParams.get("appids")!]: { data: { genres: [{ description: "Action" }] } } });
    return new Response("?", { status: 404 });
  });
  return calls;
}

let accounts = 0;
async function link(me: SignedIn, tz = NY) {
  const steamId = String(76561197960287930n + BigInt(++accounts));   // each test person their own Steam account
  await env.DB.prepare("INSERT INTO game_links (user_id, app, account_id, time_zone, linked_at, next_sync) VALUES (?, 'steam', ?, ?, ?, ?)")
    .bind(me.userId, steamId, tz, DAY1, DAY1).run();
  return { user_id: me.userId, account_id: steamId, time_zone: tz, details: "{}" };
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM catalog WHERE app = 'steam'").run();
});
afterEach(() => vi.restoreAllMocks());

describe("checking a Steam library", () => {
  it("keeps the day's snapshot, lifetime totals and unlocks; names and achievements go in the shared catalog", async () => {
    const me = await signIn();
    const calls = fakeSteam();
    const r = await syncSteam(env, await link(me), DAY1);
    expect(r).toEqual({ games: 3, played: 2, pending: 0, hidden: 0, error: null });
    expect(calls.every((u) => u.host !== "api.steampowered.com" || u.searchParams.get("key") === "fake-steam-key-for-tests")).toBe(true);
    expect(calls.filter((u) => u.host === "store.steampowered.com").every((u) => !u.searchParams.has("key"))).toBe(true);   // the key only goes to the Web API
    const h = (await getHistory(env.FILES, me.userId, "steam"))!;
    expect(h.snapshots).toEqual([{ app: "steam", game_id: "10", day: "2026-11-25", minutes: 120 }, { app: "steam", game_id: "30", day: "2026-11-25", minutes: 45 }]);
    expect(h.games.map((g) => [g.game_id, g.minutes_total, g.last_played_date])).toEqual([["10", 120, "2026-11-24"], ["20", 0, null], ["30", 45, "2026-11-24"]]);
    expect(h.achievements).toEqual([{ app: "steam", game_id: "10", achievement_id: "WIN", unlocked_at: DAY1 - 3600 },
      { app: "steam", game_id: "30", achievement_id: "WIN", unlocked_at: DAY1 - 3600 }]);
    const cat = await gamesCatalog(env.DB, "steam", ["10", "20", "30"]);
    expect(cat.games["10"]).toMatchObject({ name: "Game 10", genres: ["Action"] });
    expect(cat.games["20"]).toMatchObject({ name: "Game 20", genres: [] });
    expect(cat.achievements["10"]).toEqual([{ api: "WIN", name: "Winner", desc: "Win once", rarity: 54.32 }, { api: "ALL", name: "Everything", desc: "Do it all", rarity: 1.5 }]);
    const row = await env.DB.prepare("SELECT next_sync, details FROM game_links WHERE user_id = ?").bind(me.userId).first<{ next_sync: number; details: string }>();
    expect(JSON.parse(row!.details)).toEqual({ 10: 120, 30: 45 });
    expect(row!.next_sync).toBe(nextNightly(DAY1, NY));
  });

  it("only fetches details again for games played since, and replaces the day's snapshot", async () => {
    const me = await signIn();
    fakeSteam();
    const l = await link(me);
    await syncSteam(env, l, DAY1);
    vi.restoreAllMocks();
    const calls = fakeSteam({ minutes: { 10: 180, 20: 0, 30: 45 } });
    const details = (await env.DB.prepare("SELECT details FROM game_links WHERE user_id = ?").bind(me.userId).first<{ details: string }>())!.details;
    await syncSteam(env, { ...l, details }, DAY1 + 3600);
    expect(calls.filter((u) => u.pathname.includes("GetPlayerAchievements")).map((u) => u.searchParams.get("appid"))).toEqual(["10"]);
    const h = (await getHistory(env.FILES, me.userId, "steam"))!;
    expect(h.snapshots.filter((s) => s.game_id === "10")).toEqual([{ app: "steam", game_id: "10", day: "2026-11-25", minutes: 180 }]);
  });

  it("says so when the profile hides the library or the achievements", async () => {
    const me = await signIn();
    fakeSteam({ private: true });
    expect((await syncSteam(env, await link(me), DAY1)).error).toMatch(/Game details: Public/);
    vi.restoreAllMocks();
    fakeSteam({ hiddenAchievements: true });
    const l = (await env.DB.prepare("SELECT account_id FROM game_links WHERE user_id = ?").bind(me.userId).first<{ account_id: string }>())!;
    const r = await syncSteam(env, { user_id: me.userId, account_id: l.account_id, time_zone: NY, details: "{}" }, DAY1);
    expect(r).toMatchObject({ hidden: 2, pending: 0 });
    const row = await env.DB.prepare("SELECT details, last_error FROM game_links WHERE user_id = ?").bind(me.userId).first<{ details: string; last_error: string }>();
    expect(row).toEqual({ details: "{}", last_error: "hidden_achievements" });   // asked again next time
  });

  it("stops at its budget of Steam calls and carries on in the next check", async () => {
    const me = await signIn();
    fakeSteam({ minutes: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 1, 10 + i])) });
    const r = await syncSteam(env, await link(me), DAY1, 13);   // 1 library call + 3 per game (achievements, rarity, genres)
    expect(r.pending).toBe(16);
    const row = await env.DB.prepare("SELECT next_sync FROM game_links WHERE user_id = ?").bind(me.userId).first<{ next_sync: number }>();
    expect(row!.next_sync).toBe(DAY1);   // due again at once
  });

  it("checks each library near its owner's midnight", async () => {
    expect(new Date(nextNightly(DAY1, NY) * 1000).toISOString()).toBe("2026-11-26T04:40:00.000Z");   // 23:40 in New York
    expect(new Date(nextNightly(DAY1 + 9 * 3600, NY) * 1000).toISOString()).toBe("2026-11-27T04:40:00.000Z");   // after it: tomorrow
    const me = await signIn();
    fakeSteam();
    await link(me);
    expect(await nightlySteam(env, DAY1 - 60)).toBe(0);   // not due yet
    expect(await nightlySteam(env, DAY1)).toBeGreaterThanOrEqual(1);
  });

  it("only takes time zones it knows", () => {
    expect([timeZoneOr("America/New_York"), timeZoneOr("Not/AZone"), timeZoneOr("../etc"), timeZoneOr(undefined)]).toEqual(["America/New_York", "UTC", "UTC", "UTC"]);
  });
});

describe("Steam's sign-in", () => {
  it("links the SteamID Steam confirms, and only for the browser that started it", async () => {
    const me = await signIn();
    fakeSteam();
    const start = await call("/api/steam/login?tz=America/Chicago", { redirect: "manual" }, me);
    expect(start.status).toBe(303);
    const to = new URL(start.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://steamcommunity.com/openid/login");
    const returnTo = to.searchParams.get("openid.return_to")!;
    const state = new URL(returnTo).searchParams.get("state")!;
    const stateCookie = /mms_steam=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
    const answer = new URLSearchParams({ state, "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "id_res",
      "openid.op_endpoint": "https://steamcommunity.com/openid/login", "openid.claimed_id": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      "openid.identity": `https://steamcommunity.com/openid/id/${STEAM_ID}`, "openid.return_to": returnTo, "openid.sig": "x" });
    // without the state cookie (another browser): refused
    const stranger = await call(`/api/steam/callback?${answer}`, { redirect: "manual" }, me);
    expect(stranger.headers.get("location")).toContain("steam=expired");
    const ok = await call(`/api/steam/callback?${answer}`, { redirect: "manual", headers: { cookie: `${me.headers.cookie}; mms_steam=${stateCookie}` } }, me);
    expect(ok.headers.get("location")).toBe("/sources?add=steam&steam=ok");
    const row = await env.DB.prepare("SELECT account_id, time_zone FROM game_links WHERE user_id = ?").bind(me.userId).first();
    expect(row).toEqual({ account_id: STEAM_ID, time_zone: "America/Chicago" });
    expect(await (await call("/api/steam/status", {}, me)).json()).toMatchObject({ available: true, linked: true });
    // the same Steam account can't be linked to a second account here
    const other = await signIn();
    const start2 = await call("/api/steam/login", { redirect: "manual" }, other);
    const return2 = new URL(start2.headers.get("location")!).searchParams.get("openid.return_to")!;
    const state2 = new URL(return2).searchParams.get("state")!;
    const cookie2 = /mms_steam=([^;]+)/.exec(start2.headers.get("set-cookie")!)![1]!;
    const answer2 = new URLSearchParams({ ...Object.fromEntries(answer), state: state2, "openid.return_to": return2 });
    const taken = await call(`/api/steam/callback?${answer2}`, { redirect: "manual", headers: { cookie: `${other.headers.cookie}; mms_steam=${cookie2}` } }, other);
    expect(taken.headers.get("location")).toContain("steam=taken");
    expect((await call("/api/steam/link", { method: "DELETE" }, me)).status).toBe(200);
    expect(await (await call("/api/steam/status", {}, me)).json()).toMatchObject({ linked: false });
  });

  it("refuses an answer Steam doesn't confirm", async () => {
    const me = await signIn();
    fakeSteam({ signInValid: false });
    const start = await call("/api/steam/login", { redirect: "manual" }, me);
    const returnTo = new URL(start.headers.get("location")!).searchParams.get("openid.return_to")!;
    const state = new URL(returnTo).searchParams.get("state")!;
    const stateCookie = /mms_steam=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
    const answer = new URLSearchParams({ state, "openid.mode": "id_res", "openid.op_endpoint": "https://steamcommunity.com/openid/login",
      "openid.claimed_id": `https://steamcommunity.com/openid/id/${STEAM_ID}`, "openid.identity": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
      "openid.return_to": returnTo });
    const res = await call(`/api/steam/callback?${answer}`, { redirect: "manual", headers: { cookie: `${me.headers.cookie}; mms_steam=${stateCookie}` } }, me);
    expect(res.headers.get("location")).toContain("steam=failed");
    expect(await env.DB.prepare("SELECT 1 FROM game_links WHERE user_id = ?").bind(me.userId).first()).toBeNull();
  });

  it("needs a link before a check, and someone signed in", async () => {
    const me = await signIn();
    expect((await call("/api/steam/sync", { method: "POST" }, me)).status).toBe(409);
    expect((await call("/api/steam/status")).status).toBe(401);
  });
});
