import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../shared/src/records";
import { historyKey, putHistory } from "../src/history";
import { gunzipCapped, TooLarge } from "../src/http";
import { deleteUserData } from "../src/users";
import { call, signIn, type SignedIn } from "./helpers";

const OTHER = "b".repeat(32);
const HASH = "c".repeat(64);

function youtubeFile(extra: Record<string, unknown> = {}) {
  return {
    schema: SCHEMA_VERSION, app: "youtube",
    plays: [{ app: "youtube", item_id: "vid00000001", day: "2026-11-28", started_at: 1_795_000_000.5, tz_offset_min: -300,
      duration_s: null, flags: [] }],
    games: [], snapshots: [], achievements: [],
    events: [{ app: "youtube", kind: "ad", item_id: "ad000000001", day: "2026-11-28", started_at: 1_795_000_000,
      tz_offset_min: -300, brand: "Some Brand", title: null }],
    labels: { vid00000001: { title: "A deleted video", creator_id: "UCabc", creator: "Some Channel" } },
    prime_choice: null,
    ...extra,
  };
}

async function gzip(text: string): Promise<ArrayBuffer> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

let me: SignedIn;
let DEV: string;

async function put(app: string, body: unknown, headers: Record<string, string> = {}, who: SignedIn | null = me) {
  return call(`/api/history/${app}`, {
    method: "PUT", body: await gzip(JSON.stringify(body)), headers: { "content-type": "application/gzip", ...headers },
  }, who ?? undefined);
}

beforeEach(async () => {
  const { objects } = await env.FILES.list();
  if (objects.length) await env.FILES.delete(objects.map((o) => o.key));
  await env.DB.prepare("DELETE FROM users").run();
  me = await signIn();
  DEV = me.userId;
});

describe("who can use /api/history", () => {
  it("only someone signed in", async () => {
    expect((await put("youtube", youtubeFile(), {}, null)).status).toBe(401);
    expect((await call("/api/history")).status).toBe(401);
  });

  it("and their writes need the CSRF token", async () => {
    expect((await put("youtube", youtubeFile(), { "x-csrf-token": "something else" })).status).toBe(403);
    expect(await env.FILES.head(historyKey(DEV, "youtube"))).toBeNull();
  });

  it("each person sees only their own files", async () => {
    await put("youtube", youtubeFile());
    const other = await signIn();
    expect((await call("/api/history/youtube", {}, other)).status).toBe(404);
    expect(await (await call("/api/history", {}, other)).json()).toEqual({});
  });
});

describe("uploading history", () => {
  it("stores a valid file and records the import", async () => {
    const res = await put("youtube", youtubeFile(), { "x-file-sha256": HASH });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, rows: 2 });
    const row = await env.DB.prepare("SELECT app, rows, route, file_sha256 FROM imports WHERE user_id = ?").bind(DEV).first();
    expect(row).toEqual({ app: "youtube", rows: 2, route: "export", file_sha256: HASH });
  });

  it("gives it back exactly", async () => {
    await put("youtube", youtubeFile());
    const res = await call("/api/history/youtube", {}, me);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(JSON.parse(await gunzipCapped(res.body!, 1e6))).toEqual(youtubeFile());
  });

  it("refuses anything outside the allowlist, and stores nothing", async () => {
    const sneaky = youtubeFile();
    (sneaky.plays[0] as Record<string, unknown>).device = "Living room TV";
    expect((await put("youtube", sneaky)).status).toBe(422);
    expect((await put("youtube", youtubeFile({ search_history: [] }))).status).toBe(422);
    expect(await env.FILES.head(historyKey(DEV, "youtube"))).toBeNull();
    expect(await env.DB.prepare("SELECT count(*) AS n FROM imports").first("n")).toBe(0);
  });

  it("refuses a file for a different app than the address", async () => {
    expect((await put("netflix", youtubeFile())).status).toBe(422);
  });

  it("refuses unknown apps, plain JSON, broken gzip and bad hashes", async () => {
    expect((await put("myspace", youtubeFile())).status).toBe(404);
    const plain = await call("/api/history/youtube", {
      method: "PUT", body: JSON.stringify(youtubeFile()), headers: { "content-type": "application/json" },
    }, me);
    expect(plain.status).toBe(415);
    const broken = await call("/api/history/youtube", {
      method: "PUT", body: "not gzip at all", headers: { "content-type": "application/gzip" },
    }, me);
    expect(broken.status).toBe(400);
    expect((await put("youtube", youtubeFile(), { "x-file-sha256": "nope" })).status).toBe(400);
  });

  it("stops unpacking a zip bomb as soon as it passes the limit", async () => {
    const bomb = new Blob([await gzip(" ".repeat(200_000))]).stream();
    await expect(gunzipCapped(bomb, 10_000)).rejects.toBeInstanceOf(TooLarge);
  });
});

describe("the list of stored apps", () => {
  it("shows each app's latest import, only to its owner", async () => {
    await put("youtube", youtubeFile());
    await put("youtube", youtubeFile());
    const list = await (await call("/api/apps", {}, me)).json() as { app: string; rows: number }[];
    expect(list).toEqual([expect.objectContaining({ app: "youtube", rows: 2 })]);
    expect(await (await call("/api/apps", {}, await signIn())).json()).toEqual([]);
    expect((await call("/api/apps")).status).toBe(401);
  });

  it("drops an app once its history is deleted", async () => {
    await put("youtube", youtubeFile());
    await call("/api/history/youtube", { method: "DELETE" }, me);
    expect(await (await call("/api/apps", {}, me)).json()).toEqual([]);
  });
});

describe("deleting and downloading", () => {
  it("deletes one app's file, its imports and its summaries", async () => {
    await put("youtube", youtubeFile());
    await env.DB.prepare("INSERT INTO summaries VALUES (?, 'youtube', 'lifetime', '{}', 0)").bind(DEV).run();
    const res = await call("/api/history/youtube", { method: "DELETE" }, me);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await env.FILES.head(historyKey(DEV, "youtube"))).toBeNull();
    expect(await env.DB.prepare("SELECT count(*) AS n FROM imports").first("n")).toBe(0);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM summaries").first("n")).toBe(0);
  });

  it("deletes every app's data at once, and keeps the account", async () => {
    await put("youtube", youtubeFile());
    const res = await call("/api/history", { method: "DELETE" }, me);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await (await call("/api/apps", {}, me)).json()).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").bind(DEV).first("n")).toBe(1);
  });

  it("downloads everything that's stored", async () => {
    await put("youtube", youtubeFile());
    const res = await call("/api/history", {}, me);
    expect(await res.json()).toEqual({ youtube: youtubeFile() });
  });
});

describe("deleting an account", () => {
  it("removes history files, the profile picture and every row, and nobody else's", async () => {
    const now = 1_795_000_000;
    await env.DB.prepare("DELETE FROM users").run();
    DEV = "a".repeat(32);
    for (const id of [DEV, OTHER]) {
      await env.DB.prepare(
        "INSERT INTO users (id, email, username, password_hash, created_at, password_changed_at) VALUES (?, ?, ?, '!', ?, ?)",
      ).bind(id, `${id}@example.test`, `u${id.slice(0, 6)}`, now, now).run();
      await putHistory(env.FILES, id, youtubeFile());
    }
    const avatar = "a".repeat(40) + ".webp";
    await env.DB.prepare("INSERT INTO profiles (user_id, avatar, updated_at) VALUES (?, ?, ?)").bind(DEV, avatar, now).run();
    await env.FILES.put(`avatars/${avatar}`, "picture");
    await env.DB.prepare("INSERT INTO imports (user_id, app, imported_at, rows, route) VALUES (?, 'youtube', ?, 1, 'export')").bind(DEV, now).run();

    expect(await deleteUserData(env, DEV)).toEqual({ files: 2 });

    expect(await env.FILES.head(historyKey(DEV, "youtube"))).toBeNull();
    expect(await env.FILES.head(`avatars/${avatar}`)).toBeNull();
    for (const table of ["users", "profiles", "imports"]) {
      const column = table === "users" ? "id" : "user_id";
      expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(DEV).first("n"), table).toBe(0);
    }
    expect(await env.FILES.head(historyKey(OTHER, "youtube"))).not.toBeNull();
    expect(await env.DB.prepare("SELECT count(*) AS n FROM users WHERE id = ?").bind(OTHER).first("n")).toBe(1);
  });
});
