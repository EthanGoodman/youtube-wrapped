import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HistoryFile } from "../src/records";
import { isTemporary } from "../src/retry";
import { CATALOG_BATCH, catalogIds, historyFile, lookupAll, parseJson, readWatchHistory, storedFile } from "../src/youtube/importer";
import { parseTakeout } from "../src/youtube/takeout";
import { listZip, readFromZip, ZipRejected } from "../src/zip";
import { zip } from "./zip-writer";

const FIXTURE_BYTES = readFileSync(fileURLToPath(new URL("../../backend/tests/fixtures/watch-history.json", import.meta.url)));

const text = (s: string) => new TextEncoder().encode(s);

describe("reading a Takeout .zip", () => {
  it("finds watch-history.json in any folder, compressed or not", async () => {
    const z = zip([
      { name: "Takeout/", data: new Uint8Array() , store: true },
      { name: "Takeout/YouTube and YouTube Music/history/search-history.json", data: text("[]") },
      { name: "Takeout/YouTube and YouTube Music/history/watch-history.json", data: FIXTURE_BYTES },
    ]);
    expect((await listZip(z)).map((m) => m.name)).toHaveLength(3);
    expect(await readWatchHistory(z)).toEqual(new Uint8Array(FIXTURE_BYTES));
    const stored = zip([{ name: "a/WATCH-HISTORY.JSON", data: text("[1]"), store: true }]);
    expect(new TextDecoder().decode((await readFromZip(stored, "watch-history.json"))!)).toBe("[1]");
  });

  it("takes the .json on its own too", async () => {
    expect(await readWatchHistory(new Blob([FIXTURE_BYTES]))).toEqual(new Uint8Array(FIXTURE_BYTES));
  });

  it("says what's wrong when the history isn't there", async () => {
    await expect(readWatchHistory(zip([{ name: "Takeout/archive_browser.html", data: text("<html>") }]))).rejects.toThrow(/no watch-history.json/);
    expect(() => parseJson(text("<html>"))).toThrow(/isn't a JSON file/);
    await expect(listZip(new Blob([text("PK not really a zip")]))).rejects.toThrow(ZipRejected);
  });

  it("refuses zip bombs and files that are bigger than the zip says", async () => {
    const bomb = zip([{ name: "watch-history.json", data: new Uint8Array(4 * 1024 * 1024) }]);
    await expect(readFromZip(bomb, "watch-history.json")).rejects.toThrow(/suspiciously/);
    const liar = zip([{ name: "watch-history.json", data: FIXTURE_BYTES, lie: 10 }]);
    await expect(readFromZip(liar, "watch-history.json")).rejects.toThrow(/bigger than/);
  });
});

describe("from Takeout to the stored file", () => {
  const h = historyFile(parseTakeout(JSON.parse(FIXTURE_BYTES.toString("utf8")), "America/New_York"));

  it("is a valid history file", () => {
    expect(HistoryFile.safeParse(h).success).toBe(true);
  });

  it("asks the catalog about watched videos, ads and their channels only", () => {
    const ids = catalogIds(h);
    expect(ids.videos).toEqual(expect.arrayContaining(["ns5dln3dlr8"]));
    expect(new Set(ids.videos).size).toBe(ids.videos.length);
    expect(ids.channels).toContain("UCjtLOfx1yt1NlnFIDyAX3Ug");
  });

  it("looks up in batches the Worker accepts and merges the answers", async () => {
    const asked: number[] = [];
    const videos = Array.from({ length: CATALOG_BATCH * 2 + 7 }, (_, i) => `v${i}`);
    const res = await lookupAll({ videos, channels: ["UC1"] }, async (b) => {
      asked.push(b.videos.length + b.channels.length);
      expect(b.videos.length).toBeLessThanOrEqual(CATALOG_BATCH);
      return { v: 2, videos: Object.fromEntries(b.videos.slice(1).map((v) => [v, { s: "m" as const }])), channels: {},
        categories: { 10: "Music" }, pending: { videos: b.videos.slice(0, 1), channels: b.channels } };
    });
    expect(asked.reduce((a, b) => a + b, 0)).toBe(videos.length + 1);
    expect(Object.keys(res.videos)).toHaveLength(videos.length - 3);
    expect(res.pending.videos).toHaveLength(3);
    expect(res.pending.channels).toEqual(["UC1"]);
    expect(res.categories).toEqual({ 10: "Music" });
  });

  it("drops the export's titles where the catalog has them", () => {
    const out = storedFile(h, { videos: { ns5dln3dlr8: { status: "ok" } } as never, channels: {} });
    expect(out.labels.ns5dln3dlr8!.title).toBeNull();
    expect(out.labels.ns5dln3dlr8!.creator).toBe("W2S");
    expect(HistoryFile.safeParse(out).success).toBe(true);
  });

  describe("when the server stumbles", () => {
    const ok = (b: { videos: string[] }) => ({ v: 2 as const, videos: Object.fromEntries(b.videos.map((v) => [v, {}])), channels: {},
      categories: {}, pending: { videos: [], channels: [] } });
    const fail = (status: number) => Object.assign(new Error("nope"), { status });
    const noWait = { sleep: async () => {} };

    it("tries a request again after a temporary failure, and finishes", async () => {
      let calls = 0;
      const res = await lookupAll({ videos: ["a", "b"], channels: [] }, async (b) => {
        if (++calls < 3) throw fail(503);
        return ok(b);
      }, noWait);
      expect(Object.keys(res.videos)).toEqual(["a", "b"]);
      expect(calls).toBe(3);
    });

    it("doesn't try again when the request itself is wrong", async () => {
      let calls = 0;
      await expect(lookupAll({ videos: ["a"], channels: [] }, async () => {
        calls++;
        throw fail(401);
      }, noWait)).rejects.toMatchObject({ status: 401 });
      expect(calls).toBe(1);
    });

    it("hands over every answer it got before giving up", async () => {
      const videos = Array.from({ length: CATALOG_BATCH * 3 }, (_, i) => `v${i}`);
      const kept: string[] = [];
      await expect(lookupAll({ videos, channels: [] }, async (b) => {
        if (b.videos[0] === `v${CATALOG_BATCH * 2}`) throw fail(500);
        return ok(b);
      }, { ...noWait, parallel: 1, attempts: 2, onAnswer: (a) => { kept.push(...Object.keys(a.videos)); } })).rejects.toMatchObject({ status: 500 });
      expect(kept).toHaveLength(CATALOG_BATCH * 2);
    });

    it("counts network failures, busy and server errors as temporary", () => {
      expect([new TypeError("Failed to fetch"), fail(0), fail(429), fail(502), fail(503)].every(isTemporary)).toBe(true);
      expect([fail(400), fail(401), fail(404), fail(422), new Error("bug")].some(isTemporary)).toBe(false);
    });
  });
});
