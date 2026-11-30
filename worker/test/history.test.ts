import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../shared/src/records";
import { deleteHistory, exportHistory, getHistory, HistoryError, historyKey, putHistory } from "../src/history";

const alice = "a".repeat(32);
const bob = "b".repeat(32);

function file(app: string, plays = 3) {
  return {
    schema: SCHEMA_VERSION,
    app,
    plays: Array.from({ length: plays }, (_, i) => ({
      app, item_id: `item-${i}`, day: "2026-11-28", started_at: 1_795_000_000 + i * 600,
      tz_offset_min: -300, duration_s: 300, flags: [],
    })),
    games: [],
    snapshots: [],
    achievements: [],
    events: [],
    labels: {},
    prime_choice: null,
  };
}

describe("history files in R2", () => {
  beforeEach(async () => {
    const { objects } = await env.FILES.list();
    if (objects.length) await env.FILES.delete(objects.map((o) => o.key));
  });

  it("live at history/<user_id>/<app>.json.gz", () => {
    expect(historyKey(alice, "spotify")).toBe(`history/${alice}/spotify.json.gz`);
  });

  it("round-trip exactly, stored compressed", async () => {
    const saved = await putHistory(env.FILES, alice, file("youtube", 500));
    expect(await getHistory(env.FILES, alice, "youtube")).toEqual(saved);

    const object = await env.FILES.head(historyKey(alice, "youtube"));
    expect(object?.httpMetadata?.contentType).toBe("application/gzip");
    expect(object?.customMetadata?.schema).toBe(String(SCHEMA_VERSION));
    expect(object!.size).toBeLessThan(JSON.stringify(saved).length / 4);
  });

  it("are never written with a field outside the allowlist", async () => {
    const bad = file("netflix");
    (bad.plays[0] as Record<string, unknown>).profile = "Ethan";
    await expect(putHistory(env.FILES, alice, bad)).rejects.toThrow(HistoryError);
    expect(await env.FILES.head(historyKey(alice, "netflix"))).toBeNull();
  });

  it("refuse odd user ids and unknown apps (no path tricks)", async () => {
    expect(() => historyKey("../" + alice, "youtube")).toThrow(HistoryError);
    expect(() => historyKey(alice, "../youtube")).toThrow();
    await expect(putHistory(env.FILES, "nope", file("youtube"))).rejects.toThrow(HistoryError);
  });

  it("don't serve a stored file that was tampered with", async () => {
    const tampered = { ...file("spotify"), email: "someone@example.test" };
    const body = new Response(new Blob([JSON.stringify(tampered)]).stream().pipeThrough(new CompressionStream("gzip")));
    await env.FILES.put(historyKey(alice, "spotify"), await body.arrayBuffer());
    await expect(getHistory(env.FILES, alice, "spotify")).rejects.toThrow(HistoryError);
  });

  it("export exactly what's stored, and only that person's", async () => {
    await putHistory(env.FILES, alice, file("youtube"));
    await putHistory(env.FILES, alice, file("netflix"));
    await putHistory(env.FILES, bob, file("spotify"));
    const exported = await exportHistory(env.FILES, alice);
    expect(Object.keys(exported).sort()).toEqual(["netflix", "youtube"]);
    expect(exported.youtube).toEqual(file("youtube"));
  });

  it("delete one app, or everything for one person", async () => {
    await putHistory(env.FILES, alice, file("youtube"));
    await putHistory(env.FILES, alice, file("netflix"));
    await putHistory(env.FILES, bob, file("youtube"));

    expect(await deleteHistory(env.FILES, alice, "netflix")).toBe(1);
    expect(await deleteHistory(env.FILES, alice, "netflix")).toBe(0);
    expect(await getHistory(env.FILES, alice, "youtube")).not.toBeNull();

    expect(await deleteHistory(env.FILES, alice)).toBe(1);
    expect(await exportHistory(env.FILES, alice)).toEqual({});
    expect(await getHistory(env.FILES, bob, "youtube")).not.toBeNull();
  });
});
