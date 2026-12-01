import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDuration, topicName, videoFromApi } from "../src/youtube/api";
import { dailyCleanup } from "../src/cleanup";
import { KEEP_SECONDS, lookup, quotaDay } from "../src/youtube/catalog";
import { decodeLookup, type WireLookup } from "../../shared/src/youtube/wire";
import { call, signIn, type SignedIn } from "./helpers";

const NOW = 1_795_000_000;

/** A fake YouTube API: knows the ids in `known`, records every URL it's asked for. */
function fakeYouTube(known: Set<string>, opts: { quota?: boolean } = {}) {
  const calls: URL[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url);
    if (opts.quota) {
      return Response.json({ error: { message: "quota", errors: [{ reason: "quotaExceeded" }] } }, { status: 403 });
    }
    if (url.pathname.endsWith("/videoCategories")) {
      return Response.json({ items: [{ id: "10", snippet: { title: "Music" } }, { id: "20", snippet: { title: "Gaming" } }] });
    }
    const ids = (url.searchParams.get("id") ?? "").split(",").filter((id) => known.has(id));
    if (url.pathname.endsWith("/channels")) {
      return Response.json({ items: ids.map((id) => ({ id, snippet: { title: `Channel ${id}`, customUrl: "@x" }, statistics: { subscriberCount: "5" } })) });
    }
    return Response.json({ items: ids.map((id) => ({
      id, snippet: { title: `Video ${id}`, channelId: "UCchan", channelTitle: "Chan", categoryId: "20", publishedAt: "2020-01-02T03:04:05Z",
        thumbnails: { medium: { url: "https://i.ytimg.com/m.jpg" } } },
      contentDetails: { duration: "PT4M13S" }, statistics: { viewCount: "100" }, player: { embedWidth: "480", embedHeight: "270" },
      topicDetails: { topicCategories: ["https://en.wikipedia.org/wiki/Video_game_culture"] },
    })) });
  });
  return calls;
}

const ids = (n: number, prefix = "v") => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(10, "0")}`);
const withKey = (extra: Partial<Env> = {}): Env => ({ ...env, YOUTUBE_API_KEY: "fake-key-for-tests", ...extra });

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM catalog"), env.DB.prepare("DELETE FROM api_quota"), env.DB.prepare("DELETE FROM audit")]);
});
afterEach(() => vi.restoreAllMocks());

describe("YouTube API mapping (same as the Python enricher)", () => {
  it("reads durations, including live streams and odd ones", () => {
    expect(parseDuration("PT4M13S")).toBe(253);
    expect(parseDuration("P1DT2H")).toBe(93600);
    expect(parseDuration("P0D")).toBe(0);
    expect(parseDuration("PT")).toBeNull();
    expect(parseDuration(null)).toBeNull();
  });

  it("names topics from their Wikipedia links", () => {
    expect(topicName("https://en.wikipedia.org/wiki/Action_game")).toBe("Action game");
    expect(topicName("https://en.wikipedia.org/wiki/Hip_hop_music%E2%80%8B")).toBe("Hip hop music​");
  });

  it("keeps the fields the stats use", () => {
    const v = videoFromApi({ id: "x", snippet: { title: "A​B", tags: ["t"] }, contentDetails: { duration: "PT1M" },
      liveStreamingDetails: {}, player: { embedWidth: "270", embedHeight: "480" }, statistics: { likeCount: "7" } });
    expect(v).toMatchObject({ title: "AB", duration_s: 60, was_live: 1, embed_w: 270, embed_h: 480, like_count: 7, tags: ["t"] });
  });
});

describe("catalog lookups", () => {
  it("fetch what's unknown, then answer from the cache", async () => {
    const calls = fakeYouTube(new Set(["v0000000000"]));
    const first = await lookup(withKey(), ["v0000000000"], [], NOW);
    expect(first.videos.v0000000000).toMatchObject({ status: "ok", title: "Video v0000000000", duration_s: 253, embed_w: 480 });
    expect(first.categories).toEqual({ 10: "Music", 20: "Gaming" });
    const before = calls.length;
    const again = await lookup(withKey(), ["v0000000000"], [], NOW + 60);
    expect(again.videos.v0000000000).toEqual(first.videos.v0000000000);
    expect(calls.length).toBe(before);
  });

  it("remember videos YouTube has nothing for, and don't ask again", async () => {
    const calls = fakeYouTube(new Set());
    expect((await lookup(withKey(), ["gone0000001"], [], NOW)).videos.gone0000001!.status).toBe("missing");
    const before = calls.length;
    await lookup(withKey(), ["gone0000001"], [], NOW + 60);
    expect(calls.length).toBe(before);
  });

  it("ask again once a row is older than 30 days", async () => {
    const calls = fakeYouTube(new Set(["v0000000000"]));
    await lookup(withKey(), ["v0000000000"], [], NOW);
    const before = calls.length;
    await lookup(withKey(), ["v0000000000"], [], NOW + KEEP_SECONDS + 1);
    expect(calls.length).toBeGreaterThan(before);
  });

  it("send YouTube only ids and the parts we need", async () => {
    const calls = fakeYouTube(new Set(ids(3)));
    await lookup(withKey(), ids(3), ["UCchan"], NOW);
    for (const url of calls) {
      expect([...url.searchParams.keys()].sort()).toEqual(
        url.pathname.endsWith("/videoCategories") ? ["key", "part", "regionCode"]
          : url.pathname.endsWith("/videos") ? ["id", "key", "maxHeight", "maxResults", "part"] : ["id", "key", "maxResults", "part"],
      );
    }
  });

  it("stop at the daily budget and hand back the rest as pending", async () => {
    fakeYouTube(new Set(ids(120)));
    const res = await lookup(withKey({ YOUTUBE_DAILY_UNITS: "2" }), ids(120), [], NOW); // 1 for categories, 1 batch of 50
    expect(Object.keys(res.videos)).toHaveLength(50);
    expect(res.pending.videos).toHaveLength(70);
    expect(await env.DB.prepare("SELECT units FROM api_quota WHERE day = ?").bind(quotaDay(NOW)).first("units")).toBe(2);
  });

  it("stop when YouTube says the quota is used up", async () => {
    fakeYouTube(new Set(ids(5)), { quota: true });
    const res = await lookup(withKey(), ids(5), ["UCchan"], NOW);
    expect(res.pending).toEqual({ videos: ids(5), channels: ["UCchan"] });
  });

  it("do nothing without an API key", async () => {
    const calls = fakeYouTube(new Set(ids(2)));
    const res = await lookup({ ...env, YOUTUBE_API_KEY: undefined }, ids(2), [], NOW);
    expect(res.pending.videos).toEqual(ids(2));
    expect(calls).toHaveLength(0);
  });

  it("look up channels too", async () => {
    fakeYouTube(new Set(["UCchan"]));
    const res = await lookup(withKey(), [], ["UCchan", "UCgone"], NOW);
    expect(res.channels.UCchan).toMatchObject({ status: "ok", title: "Channel UCchan", subscriber_count: 5, handle: "@x" });
    expect(res.channels.UCgone!.status).toBe("missing");
  });
});

describe("POST /api/catalog/youtube", () => {
  let me: SignedIn;
  beforeEach(async () => {
    me = await signIn();
  });
  const post = (body: unknown, who: SignedIn | null = me) => call("/api/catalog/youtube", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  }, who ?? undefined);

  it("needs a signed-in user", async () => {
    expect((await post({ videos: [] }, null)).status).toBe(401);
  });

  it("refuses odd ids and oversized requests", async () => {
    expect((await post({ videos: ["../etc"] })).status).toBe(400);
    expect((await post({ videos: ids(501) })).status).toBe(400);
    expect((await post({ videos: "abc" })).status).toBe(400);
  });

  it("answers with the lookup, in the compact wire format", async () => {
    fakeYouTube(new Set(["v0000000000"]));
    const res = await post({ videos: ["v0000000000", "gone0000001"] });
    expect(res.status).toBe(200);
    const wire = await res.json<WireLookup>();
    expect(wire.v).toBe(2);
    expect(wire.videos.gone0000001).toEqual({ s: "m" });
    const body = decodeLookup(wire);
    expect(body.videos.v0000000000).toMatchObject({ status: "ok", title: "Video v0000000000", duration_s: 253, category_id: "20" });
    expect(body.categories).toEqual({ 10: "Music", 20: "Gaming" });
  });
});

describe("daily clean-up", () => {
  it("drops YouTube data past 30 days and audit rows past 90, and keeps the rest", async () => {
    const insert = (id: string, at: number) => env.DB.prepare(
      "INSERT INTO catalog (app, item_id, kind, status, updated_at) VALUES ('youtube', ?, 'video', 'missing', ?)").bind(id, at);
    await env.DB.batch([
      insert("old", NOW - KEEP_SECONDS - 1), insert("fresh", NOW - 60),
      env.DB.prepare("INSERT INTO audit (event, at) VALUES ('login', ?)").bind(NOW - 91 * 86400),
      env.DB.prepare("INSERT INTO audit (event, at) VALUES ('login', ?)").bind(NOW - 89 * 86400),
    ]);
    expect(await dailyCleanup(env, NOW)).toMatchObject({ catalog: 1, audit: 1 });
    const left = await env.DB.prepare("SELECT item_id FROM catalog").all<{ item_id: string }>();
    expect(left.results.map((r) => r.item_id)).toEqual(["fresh"]);
  });
});
