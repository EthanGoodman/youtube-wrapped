import { describe, expect, it } from "vitest";
import { type CatalogVideo, decodeChannel, decodeLookup, decodeVideo, encodeChannel, encodeLookup, encodeVideo } from "../src/youtube/wire";

const video = (over: Partial<CatalogVideo> = {}): CatalogVideo => ({
  status: "ok", title: "A video", channel_title: "A channel", published_at: "2020-01-02T03:04:05Z", duration_s: 253, live: "none",
  was_live: 0, category_id: "20", tags: ["one"], topics: ["Video game culture"], view_count: 100, like_count: 0,
  embed_w: 480, embed_h: 270, thumb_small: "https://i.ytimg.com/vi/abc/mqdefault.jpg", thumb_large: "https://i.ytimg.com/vi/abc/maxresdefault.jpg",
  ...over,
});

describe("the catalog wire format", () => {
  it("leaves out defaults and standard thumbnails, and gives everything back", () => {
    const w = encodeVideo("abc", video());
    expect(w).not.toHaveProperty("ts");
    expect(w).not.toHaveProperty("tl");
    expect(w).not.toHaveProperty("l");
    expect(w.lc).toBe(0);                                   // zero is a value, not a default
    expect(decodeVideo("abc", w)).toEqual(video());
  });

  it("keeps unusual thumbnails, missing ones and live streams exactly", () => {
    for (const v of [
      video({ thumb_large: "https://i.ytimg.com/vi/abc/hqdefault.jpg" }),
      video({ thumb_small: null, thumb_large: null }),
      video({ thumb_small: "https://yt3.ggpht.com/other.jpg" }),
      video({ thumb_small: "https://i.ytimg.com/vi/someoneelse/mqdefault.jpg" }),
      video({ live: "live", was_live: 1, duration_s: null, tags: [], topics: [], embed_w: -1, embed_h: -1 }),
    ]) {
      expect(decodeVideo("abc", JSON.parse(JSON.stringify(encodeVideo("abc", v))))).toEqual(v);
    }
  });

  it("sends a video YouTube has nothing for as one letter", () => {
    const missing = decodeVideo("gone", { s: "m" });
    expect(encodeVideo("gone", missing)).toEqual({ s: "m" });
    expect(missing).toMatchObject({ status: "missing", title: null, live: null, tags: [] });
  });

  it("round-trips channels and whole lookups", () => {
    const ch = { status: "ok" as const, title: "Chan", handle: "@chan", avatar_url: "https://yt3.ggpht.com/a.jpg", subscriber_count: 5,
      video_count: 0, country: null, created_at: "2010-01-01T00:00:00Z", topics: [] };
    expect(decodeChannel(encodeChannel(ch))).toEqual(ch);
    const lookup = { videos: { abc: video() }, channels: { UC1: ch }, categories: { 20: "Gaming" }, pending: { videos: ["x"], channels: [] } };
    expect(decodeLookup(JSON.parse(JSON.stringify(encodeLookup(lookup as never))))).toEqual(lookup);
  });

  it("refuses an unknown format version", () => {
    expect(() => decodeLookup({ v: 3 } as never)).toThrow();
  });
});
