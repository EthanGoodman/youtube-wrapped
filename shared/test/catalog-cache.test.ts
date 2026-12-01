import { describe, expect, it } from "vitest";
import { dueForRefresh, emptyCatalog, KEEP_MS, merge, missing, prune, REFRESH_AFTER_MS, view } from "../src/youtube/catalog-cache";
import type { WireLookup } from "../src/youtube/wire";

const DAY = 86_400_000;
const answer = (videos: string[], channels: string[] = [], pending: string[] = []): WireLookup => ({
  v: 2, videos: Object.fromEntries(videos.map((id) => [id, { t: `Video ${id}` }])),
  channels: Object.fromEntries(channels.map((id) => [id, { t: `Channel ${id}` }])),
  categories: { 20: "Gaming" }, pending: { videos: pending, channels: [] },
});

describe("the browser's catalog cache", () => {
  it("only asks for what it doesn't have", () => {
    const store = merge(emptyCatalog(), answer(["a", "b"], ["UC1"]), 0);
    expect(missing(store, { videos: ["a", "b", "c"], channels: ["UC1", "UC2"] })).toEqual({ videos: ["c"], channels: ["UC2"] });
  });

  it("keeps nothing past 30 days", () => {
    const store = prune(merge(emptyCatalog(), answer(["a"]), 0), KEEP_MS);
    expect(store.videos).toEqual({});
    expect(store.categories).toEqual({});
    expect(prune(merge(emptyCatalog(), answer(["a"]), 0), KEEP_MS - 1).videos.a).toBeDefined();
  });

  it("doesn't keep entries the server couldn't look up yet", () => {
    const store = merge(emptyCatalog(), answer(["a"], [], ["later"]), 0);
    expect(missing(store, { videos: ["a", "later"], channels: [] }).videos).toEqual(["later"]);
  });

  it("refreshes the oldest entries before they expire, a capped number at a time", () => {
    let store = merge(emptyCatalog(), answer(["old1", "old2"]), 0);
    store = merge(store, answer(["new"]), 20 * DAY);
    const due = dueForRefresh(store, { videos: ["old1", "old2", "new"], channels: [] }, REFRESH_AFTER_MS, 1);
    expect(due).toEqual({ videos: ["old1"], channels: [] });
  });

  it("decodes the facts for a set of ids and says when the oldest was fetched", () => {
    let store = merge(emptyCatalog(), answer(["a"]), 5 * DAY);
    store = merge(store, answer(["b"]), 9 * DAY);
    const { catalog, oldest } = view(store, { videos: ["a", "b", "zzz"], channels: [] });
    expect(catalog.videos.a).toMatchObject({ status: "ok", title: "Video a" });
    expect(catalog.pending.videos).toEqual(["zzz"]);
    expect(catalog.categories).toEqual({ 20: "Gaming" });
    expect(oldest).toBe(5 * DAY);
  });
});
