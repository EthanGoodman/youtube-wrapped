/** Spotify in the browser: reading the exports, the stored history, music lookups and the music stats (made-up data). */
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { buildSpotify, musicWants } from "../src/spotify/build";
import { albumArt, artistPhoto, displayGenre, genresFrom, pyTitle } from "../src/spotify/catalog";
import { baseId, historyFile, readSpotifyFiles } from "../src/spotify/importer";
import { emptyStore, lookupMusic, merge, missing, prune, top, view } from "../src/spotify/lookup";
import { HistoryFile } from "../src/records";
import { StatsApi } from "../src/stats/api";
import PLATFORMS from "../src/generated/platforms.json";
import { zip } from "./zip-writer";

const T1 = "4uLU6hMCjMI75M1A2tKUQC";
const T2 = "7qiZfU4dY1lWllzX7mPBI3";
const T3 = "0VjIjW4GlUZAMYd2vXMi3b";
const ext = (ts: string, ms: number, track: string, artist: string, album: string, uri: string | null, extra: object = {}) => ({
  ts, ms_played: ms, master_metadata_track_name: track, master_metadata_album_artist_name: artist, master_metadata_album_album_name: album,
  spotify_track_uri: uri ? `spotify:track:${uri}` : null, platform: "iOS 17 (iPhone15,2)", ip_addr: "203.0.113.9", conn_country: "US",
  username: "someone", shuffle: false, skipped: false, offline: false, reason_start: "trackdone", reason_end: "trackdone", ...extra,
});
const EXTENDED = [
  ext("2025-03-01T20:04:00Z", 240_000, "Shape of You", "Ed Sheeran", "÷", T1),
  ext("2025-03-01T20:08:00Z", 10_000, "Shape of You", "Ed Sheeran", "÷", T1),                 // under 30 s: a skip
  ext("2025-03-01T20:12:00Z", 200_000, "Blinding Lights", "The Weeknd", "After Hours", T2),
  ext("2025-03-02T09:00:00Z", 230_000, "Shape of You", "Ed Sheeran", "÷ (Deluxe)", T1),        // the album re-released
  ext("2025-03-02T09:05:00Z", 190_000, "Starboy", "The Weeknd", "Starboy", T3),
  { ts: "2025-03-02T10:00:00Z", ms_played: 1_800_000, episode_name: "A podcast", spotify_episode_uri: "spotify:episode:x" },   // not music
];
const ACCOUNT = [
  { endTime: "2025-03-02 09:05", artistName: "The Weeknd", trackName: "Starboy", msPlayed: 190_000 },   // the same day as extended: dropped
  { endTime: "2025-03-03 08:00", artistName: "The Weeknd", trackName: "Starboy", msPlayed: 190_000 },   // takes Starboy's id
  { endTime: "2025-03-03 08:10", artistName: "Unknown Band", trackName: "Demo", msPlayed: 60_000 },     // no id anywhere: a name id
];
const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const file = (name: string, v: unknown) => new File([json(v)], name);

describe("reading Spotify's exports", () => {
  it("reads every history file in the .zip, and .json files as they are", async () => {
    const z = new File([zip([{ name: "Spotify Extended Streaming History/Streaming_History_Audio_2025.json", data: json(EXTENDED) },
      { name: "Spotify Extended Streaming History/ReadMeFirst_ExtendedStreamingHistory.pdf", data: json("x") },
      { name: "MyData/Userdata.json", data: json({ email: "x@example.com" }) }])], "my_spotify_data.zip");
    const { plays, files } = await readSpotifyFiles([z, file("StreamingHistory_music_0.json", ACCOUNT)]);
    expect(files).toBe(2);
    expect(plays.filter((p) => p.source === "extended")).toHaveLength(5);   // the podcast is skipped
    expect(plays.filter((p) => p.source === "account")).toHaveLength(3);
  });

  it("refuses files that aren't a streaming history", async () => {
    await expect(readSpotifyFiles([file("Userdata.json", {})])).rejects.toThrow(/isn't a Spotify streaming history/);
    await expect(readSpotifyFiles([new File([zip([{ name: "a.txt", data: json(1) }])], "x.zip")])).rejects.toThrow(/No Streaming_History_Audio/);
  });

  it("keeps only names, times and lengths: never IPs, countries, usernames or devices", async () => {
    const { plays } = await readSpotifyFiles([file("Streaming_History_Audio_2025.json", EXTENDED), file("StreamingHistory_music_0.json", ACCOUNT)]);
    const h = HistoryFile.parse(historyFile(plays, "UTC"));
    expect(JSON.stringify(h)).not.toMatch(/203\.0\.113|someone|iPhone|"US"|podcast/);
    // the account row on an extended day is dropped; the other Starboy takes the extended id; the demo a name id
    expect(h.plays.map((p) => baseId(p.item_id))).toEqual([`track:${T1}`, `track:${T1}`, `track:${T2}`, `track:${T1}`, `track:${T3}`,
      `track:${T3}`, "track:unknown-band|demo"]);
    expect(h.plays[1]!.flags).toEqual(["not_stream"]);
    // the re-released album is its own name variant, so that play keeps its own album
    expect(h.plays[3]!.item_id).toBe(`track:${T1}~1`);
    expect(h.labels[`track:${T1}~1`]).toEqual({ title: "Shape of You", creator_id: null, creator: "Ed Sheeran", album: "÷ (Deluxe)" });
    expect(h.plays[0]!.started_at).toBe(Date.UTC(2025, 2, 1, 20, 0) / 1000);   // started = ended - played
  });
});

describe("music lookups", () => {
  it("reads album art, artist photos and genres the way the Python app does", () => {
    expect(albumArt({ thumbnail_url: "https://image-cdn-ak.spotifycdn.com/image/ab67616d00001e02abcdef0123456789abcd" }))
      .toEqual({ small: "https://i.scdn.co/image/ab67616d00001e02abcdef0123456789abcd", large: "https://i.scdn.co/image/ab67616d0000b273abcdef0123456789abcd" });
    expect(albumArt({ thumbnail_url: "https://evil.example/image/abc" })).toBeNull();
    const dz = { data: [{ name: "ED SHEERAN", picture_medium: "https://cdn-images.dzcdn.net/images/artist/abc/250x250.jpg", picture_big: "b" },
      { name: "Nobody", picture_medium: "https://cdn-images.dzcdn.net/images/artist//250x250.jpg" }] };
    expect(artistPhoto(dz, "Ed Sheeran")).toEqual({ small: "https://cdn-images.dzcdn.net/images/artist/abc/250x250.jpg", large: "b" });
    expect(artistPhoto(dz, "Nobody")).toBeNull();
    expect(artistPhoto(dz, "Someone Else")).toBeNull();
    const tags = { toptags: { tag: [{ name: "Pop", count: 100 }, { name: "seen live", count: 90 }, { name: "british", count: 80 },
      { name: "singer-songwriter", count: 70 }, { name: "acoustic", count: 60 }, { name: "2010s", count: 50 }, { name: "folk", count: 40 },
      { name: "rock", count: 30 }, { name: "rare", count: 10 }] } };
    expect(genresFrom(tags, "Ed Sheeran")).toEqual(["pop", "acoustic", "folk"]);
    expect([displayGenre("hip hop"), displayGenre("post-punk"), displayGenre("r&b"), pyTitle("2step garage")]).toEqual(["Hip-Hop", "Post-Punk", "R&B", "2Step Garage"]);
  });

  it("asks again for what a request handed back, and keeps answers 30 days", async () => {
    let calls = 0;
    const post = async (b: { albums: { id: string; track: string }[]; artists: string[] }) => {
      calls++;
      const [first, ...rest] = b.artists;
      return { albums: {}, artists: first ? { [first]: { photo: null, genres: [] } } : {}, pending: { albums: b.albums, artists: rest } };
    };
    const out = await lookupMusic({ albums: [], artists: ["a", "b"] }, post, { sleep: async () => {} });
    expect(Object.keys(out.artists).sort()).toEqual(["a", "b"]);
    expect(calls).toBe(2);
    const now = Date.now();
    let store = merge(emptyStore(), out, now - 31 * 86_400_000);
    expect(Object.keys(prune(store, now).artists)).toEqual([]);
    store = merge(emptyStore(), out, now);
    expect(missing(store, { albums: [], artists: ["a", "c"] })).toEqual({ albums: [], artists: ["c"] });
    expect(view(store).artists.a).toEqual({ photo: null, genres: [] });
    expect(top({ albums: [], artists: ["a", "b", "c"] }, 2).artists).toEqual(["a", "b"]);
  });
});

describe("building and answering", () => {
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;
  beforeAll(async () => { SQL = await initSqlJs(); });

  async function db() {
    const { plays } = await readSpotifyFiles([file("Streaming_History_Audio_2025.json", EXTENDED), file("StreamingHistory_music_0.json", ACCOUNT)]);
    const h = historyFile(plays, "UTC");
    const want = musicWants(h);
    expect(want.artists).toEqual(["The Weeknd", "Ed Sheeran", "Unknown Band"]);   // most listened first
    expect(want.albums.map((a) => a.id)).toContain("album:ed-sheeran|");          // "÷" has no letters: an empty slug, as Python's
    return buildSpotify(SQL, h, {
      albums: { "album:the-weeknd|after-hours": { small: "https://i.scdn.co/image/s", large: "https://i.scdn.co/image/l" } },
      artists: { "The Weeknd": { photo: { small: "https://dz/s.jpg", large: "https://dz/l.jpg" }, genres: ["pop", "canadian", "r&b"] } },
    }, { timeZone: "UTC" });
  }

  it("counts streams, credits skips per track, and puts art, photos and genres on", async () => {
    const d = await db();
    expect(d.value("SELECT COUNT(*) FROM watches")).toBe(6);   // 7 plays, one under 30 s
    expect(d.value(`SELECT extra FROM items WHERE item_id = 'track:${T1}'`)).toBe('{"plays": 3, "skips": 1}');
    expect(d.value(`SELECT album_id FROM items WHERE item_id = 'track:${T1}'`)).toBe("album:ed-sheeran|");
    expect(d.value(`SELECT thumb_small FROM items WHERE item_id = 'track:${T2}'`)).toBe("https://i.scdn.co/image/s");
    expect(d.value("SELECT avatar_url FROM creators WHERE creator_id = 'artist:the-weeknd'")).toBe("https://dz/s.jpg");
    expect(d.tuples(`SELECT genre FROM item_genres WHERE item_id = 'track:${T3}'`).flat()).toEqual(["Pop", "R&B"]);   // places aren't genres
    expect(d.getMeta("extra_capabilities")).toBe("time_of_day,genres");
  });

  it("answers the music pages", async () => {
    const d = await db();
    const ctx = { db: d, timeZone: "UTC", today: "2025-12-01", platform: { ...PLATFORMS.find((p) => p.id === "spotify")! } };
    const api = new StatsApi();
    const albums = api.handle(ctx, "/api/top/albums?range=all&metric=time").body as { items: { key: string; title: string; artist: string }[] };
    // a track's plays count for its album (Shape of You's two streams, both ÷), as on the Python app
    expect(albums.items.map((a) => [a.key, a.title, a.artist])).toEqual([["album:ed-sheeran|", "÷", "Ed Sheeran"],
      ["album:the-weeknd|starboy", "Starboy", "The Weeknd"], ["album:the-weeknd|after-hours", "After Hours", "The Weeknd"]]);
    const rec = api.handle(ctx, "/api/music/records?range=all").body as { on_repeat: unknown; most_skipped: { key: string; skips: number } };
    expect(rec.most_skipped).toMatchObject({ key: `track:${T1}`, skips: 1 });
    const album = api.handle(ctx, `/api/album/${encodeURIComponent("album:the-weeknd|after-hours")}?range=all`);
    expect(album.status).toBe(200);
    expect((album.body as { album: { cover: string } }).album.cover).toBe("https://i.scdn.co/image/s");
    const w = api.handle(ctx, "/api/wrapped/2025").body as { kind: string; top_artists: { key: string }[]; platform: string };
    expect(w).toMatchObject({ kind: "music", platform: "spotify" });
    expect(w.top_artists[0]!.key).toBe("artist:the-weeknd");
    // music pages exist only for music apps
    const yt = { ...ctx, platform: { ...PLATFORMS.find((p) => p.id === "youtube")! } };
    expect(api.handle(yt, "/api/music/records").status).toBe(404);
  });
});
