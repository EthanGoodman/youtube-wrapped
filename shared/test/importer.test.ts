import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { HistoryFile } from "../src/records";
import type { CatalogLookup } from "../src/youtube/catalog";
import { CATALOG_BATCH, catalogIds, historyFile, lookupAll, parseJson, readWatchHistory, storedFile } from "../src/youtube/importer";
import { parseTakeout } from "../src/youtube/takeout";
import { listZip, readFromZip, ZipRejected } from "../src/zip";

const FIXTURE_BYTES = readFileSync(fileURLToPath(new URL("../../backend/tests/fixtures/watch-history.json", import.meta.url)));

/** A minimal .zip writer for tests. `lie` overrides the size written in the directory. */
function zip(files: { name: string; data: Uint8Array; store?: boolean; lie?: number }[]): Blob {
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const f of files) {
    const name = enc.encode(f.name);
    const body = f.store ? f.data : new Uint8Array(deflateRawSync(f.data));
    const size = f.lie ?? f.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, f.store ? 0 : 8, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(10, f.store ? 0 : 8, true);
    central.setUint32(20, body.length, true);
    central.setUint32(24, size, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    dir.push(new Uint8Array(central.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const dirSize = dir.reduce((s, d) => s + d.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)]);
}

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
      return { videos: Object.fromEntries(b.videos.slice(1).map((v) => [v, { status: "missing" }])), channels: {},
        categories: { 10: "Music" }, pending: { videos: b.videos.slice(0, 1), channels: b.channels } } as unknown as CatalogLookup;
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
});
