/// <reference lib="webworker" />
/**
 * Cloud mode's engine, in a Web Worker so the page never freezes: it downloads the person's history file,
 * looks titles up in the shared catalog, builds the stats database in memory (sql.js) and answers the same
 * /api/... calls the Python app answers. Imports (a Takeout .zip) are parsed here too, so the raw export
 * never leaves the browser; only the minimized history file is uploaded.
 */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { HistoryFile } from "../../../shared/src/records";
import { StatsApi } from "../../../shared/src/stats/api";
import { Db } from "../../../shared/src/stats/db";
import { todayIn } from "../../../shared/src/stats/py";
import { buildYouTube } from "../../../shared/src/youtube/build";
import type { CatalogLookup } from "../../../shared/src/youtube/catalog";
import { catalogIds, historyFile, lookupAll, parseJson, readWatchHistory, storedFile } from "../../../shared/src/youtube/importer";
import { parseTakeout } from "../../../shared/src/youtube/takeout";
import { ZipRejected } from "../../../shared/src/zip";
import PLATFORMS from "../../../shared/src/generated/platforms.json";
import PERSONALITIES from "../../../shared/src/generated/personalities-youtube.json";
import { cacheDelete, cacheGet, cachePut } from "./cache";
import type { EngineRequest, EngineResponse, Job } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

/** Apps whose stats this engine computes. The rest are listed as not supported yet. */
const PORTED = new Set(["youtube"]);
/** Search history is never stored, so the Search page doesn't exist here. */
const DROPPED_CAPABILITIES = new Set(["search"]);
/** The catalog's facts may be kept at most 30 days (YouTube API terms), and so may a database built from them. */
const CACHE_DAYS = 30;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let sqlPromise: Promise<SqlJsStatic> | null = null;
const sql = () => (sqlPromise ??= initSqlJs({ locateFile: () => wasmUrl }));

type Loaded = { db: Db | null; pending: number };
const loaded = new Map<string, Promise<Loaded>>();
const api = new StatsApi();
let job: Job | null = null;
let cancelRequested = false;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function descriptor(p: (typeof PLATFORMS)[number]) {
  const ported = PORTED.has(p.id);
  return { ...p, implemented: ported, issue: ported ? null : p.issue,
    capabilities: p.capabilities.filter((c) => !DROPPED_CAPABILITIES.has(c)) };
}
const platformOf = (id: string) => {
  const p = PLATFORMS.find((x) => x.id === id);
  return p ? descriptor(p) : null;
};

async function server(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  if (res.status === 401) throw new HttpError(401, "Sign in to see your stats.");
  return res;
}

async function sha256(data: BufferSource): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pipeBytes(data: Uint8Array | ArrayBuffer, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

const postCatalog = async (body: { videos: string[]; channels: string[] }): Promise<CatalogLookup> => {
  const res = await server("/api/catalog/youtube", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new HttpError(res.status, "Couldn't look up video titles right now. Try again in a minute.");
  return res.json() as Promise<CatalogLookup>;
};

/** Build (or reopen from the browser's cache) the stats database for an app. */
async function build(app: string, gz: ArrayBuffer, sha: string, onStep: (line: string) => void = () => {}): Promise<Loaded> {
  const SQL = await sql();
  const cached = await cacheGet(app);
  if (cached && cached.sha === sha && Date.now() - cached.savedAt < CACHE_DAYS * 86_400_000) {
    return { db: new Db(new SQL.Database(cached.bytes)), pending: 0 };
  }
  const history = HistoryFile.parse(JSON.parse(new TextDecoder().decode(await pipeBytes(gz, new DecompressionStream("gzip")))));
  const ids = catalogIds(history);
  onStep(`Looking up ${ids.videos.length.toLocaleString("en-US")} videos and ${ids.channels.length.toLocaleString("en-US")} channels`);
  const catalog = await lookupAll(ids, postCatalog, (done, total) => {
    if (done === total || done % 5000 < 500) onStep(`Looked up ${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`);
  });
  onStep("Working out your stats");
  const db = buildYouTube(SQL, history, catalog, { timeZone });
  const pending = catalog.pending.videos.length + catalog.pending.channels.length;
  // a partial lookup isn't cached, so the next visit asks for the rest
  if (!pending) await cachePut(app, { sha, savedAt: Date.now(), bytes: db.raw.export() });
  return { db, pending };
}

function load(app: string): Promise<Loaded> {
  let p = loaded.get(app);
  if (!p) {
    p = (async () => {
      const res = await server(`/api/history/${app}`);
      if (res.status === 404) {
        await cacheDelete(app);
        return { db: null, pending: 0 };
      }
      if (!res.ok) throw new HttpError(res.status, "Couldn't load your history.");
      const gz = await res.arrayBuffer();
      return build(app, gz, await sha256(gz));
    })();
    p.catch(() => loaded.delete(app));
    loaded.set(app, p);
  }
  return p;
}

function headline(db: Db) {
  const [n, est, first, last] = db.one("SELECT COUNT(*), SUM(CASE WHEN is_background = 1 THEN 0 ELSE est_s END), "
    + "MIN(local_date), MAX(local_date) FROM watches") ?? [];
  return { has_data: Boolean(n), items: Number(n ?? 0), est_s: Number(est ?? 0), first_date: first ?? null, last_date: last ?? null };
}

async function platforms() {
  return Promise.all(PLATFORMS.map(async (p) => {
    const d = { ...descriptor(p), has_data: false };
    if (!d.implemented) return d;
    const { db } = await load(p.id);
    return db ? { ...d, ...headline(db) } : d;
  }));
}

async function hubYears() {
  const years = new Map<number, Record<string, number>>();
  for (const id of PORTED) {
    const { db } = await load(id);
    if (!db) continue;
    for (const [y, est] of db.tuples("SELECT year, SUM(CASE WHEN is_background = 1 THEN 0 ELSE est_s END) FROM watches GROUP BY year")) {
      if (est) years.set(Number(y), { ...years.get(Number(y)), [id]: Number(est) });
    }
  }
  return [...years.entries()].sort((a, b) => a[0] - b[0])
    .map(([year, by]) => ({ year, est_s: Object.values(by).reduce((s, v) => s + v, 0), by_platform: by }));
}

async function sources() {
  const p = platformOf("youtube")!;
  const { db } = await load("youtube").catch(() => ({ db: null }));
  const h = db ? headline(db) : null;
  return {
    keychain: "", developer: false,
    sources: [{
      id: p.id, name: p.name, family: p.family, auth: "file", official: true, export_steps: p.export_steps,
      export_wait: p.export_wait, folder: "", secrets: [], can: { upload: true, fetch: false, enrich: false, sync: false }, sync: null,
      status: { has_data: Boolean(h?.has_data), rows: h?.items ?? 0, first_date: h?.first_date ?? null, last_date: h?.last_date ?? null,
        built_at: db?.getMeta("built_at") ?? null, files: 0 },
      job: job?.platform === "youtube" ? job : null,
    }],
  };
}

function step(line: string) {
  if (!job) return;
  job = { ...job, lines: [...job.lines, line] };
  if (cancelRequested) throw new HttpError(499, "Cancelled");
}

/** Takeout → minimized history file → stored for the person → stats rebuilt. */
async function importYouTube(file: Blob): Promise<void> {
  job = { id: String(Date.now()), platform: "youtube", step: "ingest", state: "running", lines: [], error: null,
    started: Date.now() / 1000, ended: null, cancelling: false };
  cancelRequested = false;
  try {
    step("Reading watch-history.json");
    const raw = await readWatchHistory(file);
    const parsed = parseTakeout(parseJson(raw), timeZone);
    if (!parsed.plays.length) throw new ZipRejected("No watched videos in this file. Is YouTube history turned on for your account?");
    step(`Found ${parsed.plays.length.toLocaleString("en-US")} videos watched and ${parsed.counts.ad.toLocaleString("en-US")} ads (searches are never kept)`);
    const h = historyFile(parsed);
    const ids = catalogIds(h);
    step(`Looking up ${ids.videos.length.toLocaleString("en-US")} videos and ${ids.channels.length.toLocaleString("en-US")} channels`);
    const catalog = await lookupAll(ids, postCatalog, (done, total) => {
      if (done === total || done % 5000 < 500) step(`Looked up ${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`);
    });
    const stored = storedFile(h, catalog);
    step("Saving to your account");
    const gz = await pipeBytes(new TextEncoder().encode(JSON.stringify(stored)), new CompressionStream("gzip"));
    const res = await server("/api/history/youtube", { method: "PUT", body: gz as BlobPart,
      headers: { "content-type": "application/gzip", "x-file-sha256": await sha256(raw as BufferSource) } });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({})) as { error?: string };
      throw new HttpError(res.status, detail.error === "too_large" ? "This history is too big to save." : "Couldn't save your history. Try again.");
    }
    step("Working out your stats");
    loaded.delete("youtube");
    const done = build("youtube", gz.buffer as ArrayBuffer, await sha256(gz as BufferSource), step);
    loaded.set("youtube", done);
    const { pending } = await done;
    if (pending) step(`${pending.toLocaleString("en-US")} titles couldn't be looked up today; they'll fill in on a later visit`);
    job = { ...job!, state: "done", ended: Date.now() / 1000 };
  } catch (e) {
    const cancelled = e instanceof HttpError && e.status === 499;
    job = { ...job!, state: cancelled ? "cancelled" : "failed", ended: Date.now() / 1000,
      error: cancelled ? null : e instanceof ZipRejected || e instanceof HttpError ? e.message : "Something went wrong reading this file." };
    if (!cancelled && !(e instanceof ZipRejected || e instanceof HttpError)) console.error(e);
  }
}

async function remove(app: string) {
  const res = await server(`/api/history/${app}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new HttpError(res.status, "Couldn't delete it. Try again.");
  loaded.delete(app);
  await cacheDelete(app);
  if (job?.platform === app) job = null;
  return { ok: true };
}

async function handle(req: EngineRequest): Promise<unknown> {
  const u = new URL(req.url, self.location.origin);
  const path = u.pathname;
  if (req.method === "GET") {
    if (path === "/api/platforms") return platforms();
    if (path === "/api/hub/years") return hubYears();
    if (path === "/api/sources") return sources();
    const app = u.searchParams.get("platform") ?? "youtube";
    const platform = platformOf(app);
    if (!platform) throw new HttpError(404, `unknown platform: ${app}`);
    if (!platform.implemented) throw new HttpError(404, `${platform.name} isn't supported yet`);
    const { db } = await load(app);
    if (!db) throw new HttpError(503, `No ${platform.name} data yet. Add it on the Add an app page.`);
    const res = api.handle({ db, timeZone, today: todayIn(timeZone), platform, personalities: PERSONALITIES }, path + u.search);
    if (res.status !== 200) throw new HttpError(res.status, (res.body as { detail: string }).detail);
    return res.body;
  }
  const m = /^\/api\/sources\/([a-z_]+)(?:\/(upload|cancel))?$/.exec(path);
  if (m && m[1] === "youtube") {
    if (req.method === "POST" && m[2] === "upload") {
      if (job?.state === "running") throw new HttpError(409, "An import is already running");
      if (!(req.body instanceof Blob)) throw new HttpError(400, "no file");
      void importYouTube(req.body);
      return { ok: true };
    }
    if (req.method === "POST" && m[2] === "cancel") {
      cancelRequested = true;
      if (job) job = { ...job, cancelling: true };
      return { ok: true };
    }
    if (req.method === "DELETE" && !m[2]) return remove("youtube");
  }
  throw new HttpError(404, "Not Found");
}

self.onmessage = async (ev: MessageEvent<EngineRequest>) => {
  const req = ev.data;
  let res: EngineResponse;
  try {
    res = { id: req.id, status: 200, body: await handle(req) };
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    res = { id: req.id, status: e instanceof HttpError ? e.status : 500,
      body: { detail: e instanceof HttpError ? e.message : "Something went wrong working out your stats." } };
  }
  self.postMessage(res);
};
