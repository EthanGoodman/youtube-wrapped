import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MusicLookups } from "../src/music/lookup";
import { call, signIn, type SignedIn } from "./helpers";

const NOW = 1_795_000_000;
const TRACK = "4uLU6hMCjMI75M1A2tKUQC";

/** Fake Spotify oEmbed, Deezer and Last.fm; records every URL asked for. */
function fakeServices(opts: { deezer429?: boolean } = {}) {
  const calls: URL[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url);
    if (url.host === "open.spotify.com") return Response.json({ thumbnail_url: "https://image-cdn-ak.spotifycdn.com/image/ab67616d00001e02aaaaaaaaaaaaaaaaaaaaaaaa" });
    if (url.host === "api.deezer.com") {
      if (opts.deezer429) return new Response("slow down", { status: 429 });
      return Response.json({ data: [{ name: url.searchParams.get("q"), picture_medium: "https://cdn-images.dzcdn.net/images/artist/x/250.jpg", picture_big: "https://cdn-images.dzcdn.net/images/artist/x/500.jpg" }] });
    }
    if (url.host === "ws.audioscrobbler.com") return Response.json({ toptags: { tag: [{ name: "pop", count: 100 }, { name: "seen live", count: 90 }] } });
    return new Response("?", { status: 404 });
  });
  return calls;
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM catalog WHERE app = 'spotify'").run();
});
afterEach(() => vi.restoreAllMocks());

describe("music lookups", () => {
  it("looks albums and artists up once, then answers from the shared catalog", async () => {
    const calls = fakeServices();
    const req = { albums: [{ id: "album:ed-sheeran|divide", track: TRACK }], artists: ["Ed Sheeran"] };
    const first = await new MusicLookups(env.DB, "fake-lastfm", NOW).run(req);
    expect(first.albums["album:ed-sheeran|divide"]).toEqual({ small: "https://i.scdn.co/image/ab67616d00001e02aaaaaaaaaaaaaaaaaaaaaaaa",
      large: "https://i.scdn.co/image/ab67616d0000b273aaaaaaaaaaaaaaaaaaaaaaaa" });
    expect(first.artists["Ed Sheeran"]).toEqual({ photo: { small: "https://cdn-images.dzcdn.net/images/artist/x/250.jpg",
      large: "https://cdn-images.dzcdn.net/images/artist/x/500.jpg" }, genres: ["pop"] });
    expect(calls.map((u) => u.host).sort()).toEqual(["api.deezer.com", "open.spotify.com", "ws.audioscrobbler.com"]);
    const again = await new MusicLookups(env.DB, "fake-lastfm", NOW + 60).run(req);
    expect(again).toEqual(first);
    expect(calls).toHaveLength(3);
    // after 30 days, asked again
    await new MusicLookups(env.DB, "fake-lastfm", NOW + 31 * 86400).run(req);
    expect(calls).toHaveLength(6);
  });

  it("hands back what a rate-limiting service couldn't answer, and leaves genres out without a key", async () => {
    fakeServices({ deezer429: true });
    const out = await new MusicLookups(env.DB, undefined, NOW).run({ albums: [], artists: ["A", "B"] });
    expect(out.artists).toEqual({});
    expect(out.pending.artists.sort()).toEqual(["A", "B"]);
    vi.restoreAllMocks();
    fakeServices();
    const later = await new MusicLookups(env.DB, undefined, NOW).run({ albums: [], artists: ["A"] });
    expect(later.artists.A!.genres).toBeNull();
  });

  it("stops at its budget of outside calls", async () => {
    const calls = fakeServices();
    const artists = Array.from({ length: 20 }, (_, i) => `Artist ${i}`);
    const out = await new MusicLookups(env.DB, "fake-lastfm", NOW, 10).run({ albums: [], artists });
    expect(calls.length).toBeLessThanOrEqual(10);
    expect(Object.keys(out.artists).length + out.pending.artists.length).toBe(20);
    expect(out.pending.artists.length).toBeGreaterThan(0);
  });
});

describe("POST /api/catalog/music", () => {
  let me: SignedIn;
  beforeEach(async () => { me = await signIn(); });

  it("needs someone signed in and checks the request", async () => {
    fakeServices();
    const body = (b: unknown) => ({ method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
    expect((await call("/api/catalog/music", body({ artists: ["x"] }))).status).toBe(401);
    expect((await call("/api/catalog/music", body({ albums: [{ id: "album:x|y", track: "not-a-track-id" }] }), me)).status).toBe(400);
    expect((await call("/api/catalog/music", body({ artists: Array(21).fill("x") }), me)).status).toBe(400);
    const res = await call("/api/catalog/music", body({ albums: [{ id: "album:x|y", track: TRACK }], artists: ["X"] }), me);
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json() as { albums: object }).albums)).toEqual(["album:x|y"]);
  });
});
