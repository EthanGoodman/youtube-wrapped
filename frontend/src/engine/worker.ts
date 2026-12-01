/// <reference lib="webworker" />
/**
 * The stats engine, in a Web Worker so the page never freezes. For each app computed in the browser it
 * downloads the person's history file, looks titles up in the shared catalog, builds the stats database in
 * memory (sql.js) and answers stats requests with the same JSON as the stats API. Imports (a Takeout .zip)
 * are read here too, so the raw export never leaves the browser: only the minimized history file is uploaded.
 */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { BROWSER_APPS, DROPPED_CAPABILITIES } from "../../../shared/src/browser-apps";
import PLATFORMS from "../../../shared/src/generated/platforms.json";
import PERSONALITIES from "../../../shared/src/generated/personalities-youtube.json";
import { HistoryFile } from "../../../shared/src/records";
import { StatsApi } from "../../../shared/src/stats/api";
import { Db } from "../../../shared/src/stats/db";
import { todayIn } from "../../../shared/src/stats/py";
import { buildYouTube } from "../../../shared/src/youtube/build";
import { dueForRefresh, emptyCatalog, type Ids, KEEP_MS, merge, missing, prune, view } from "../../../shared/src/youtube/catalog-cache";
import { catalogIds, historyFile, lookupAll, parseJson, readWatchHistory, storedFile } from "../../../shared/src/youtube/importer";
import { parseTakeout } from "../../../shared/src/youtube/takeout";
import type { BrowserCatalog, WireLookup } from "../../../shared/src/youtube/wire";
import { ZipRejected } from "../../../shared/src/zip";
import { ApiError, getJson, readError, sendBody, sendJson, setCsrfToken } from "../data/http";
import { cacheClear, cacheDelete, catalogGet, catalogPut, statsGet, statsPut } from "./cache";
import type { EngineReply, EngineRequest, Envelope, Headline, HubYear, ImportJob } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const num = (n: number) => n.toLocaleString("en-US");

let sqlPromise: Promise<SqlJsStatic> | null = null;
const sql = () => (sqlPromise ??= initSqlJs({ locateFile: () => wasmUrl }));

const loaded = new Map<string, Promise<Db | null>>();
const api = new StatsApi();
let job: ImportJob | null = null;
let cancelRequested = false;

class Cancelled extends Error {}

function descriptor(app: string) {
  const p = PLATFORMS.find((x) => x.id === app);
  if (!p) throw new ApiError(404, `Unknown app: ${app}`, "unknown_app");
  return { ...p, capabilities: p.capabilities.filter((c) => !DROPPED_CAPABILITIES.includes(c)) };
}

function requireBrowserApp(app: string): void {
  if (!BROWSER_APPS.includes(app)) throw new ApiError(404, `${descriptor(app).name} isn't supported yet.`, "not_supported");
}

async function sha256(data: BufferSource): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pipe(data: BlobPart, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}

const postCatalog = (body: Ids) => sendJson<WireLookup>("POST", "/api/catalog/youtube", body);

/** Whose stats these are: cached databases are kept per person, so a shared browser never mixes them up. */
let me: Promise<string> | null = null;
const userId = () => (me ??= getJson<{ user: { id: string } | null }>("/api/account/me").then((r) => {
  if (!r.user) throw new ApiError(401, "Sign in to see your stats.", "sign_in_required");
  return r.user.id;
}).catch((e) => {
  me = null;
  throw e;
}));
const cacheKey = async (app: string) => `${await userId()}:${app}`;

/**
 * The catalog facts for these ids: from this browser's catalog store, asking the server only for what it
 * doesn't have yet (or has expired). Also says when the oldest fact was fetched.
 */
async function catalogFor(key: string, ids: Ids, onStep: (line: string) => void): Promise<{ catalog: BrowserCatalog; oldest: number }> {
  let store = prune((await catalogGet(key)) ?? emptyCatalog(), Date.now());
  const need = missing(store, ids);
  const count = need.videos.length + need.channels.length;
  if (count || !Object.keys(store.categories).length) {
    const already = ids.videos.length + ids.channels.length - count;
    if (count) onStep(`Looking up ${num(need.videos.length)} videos and ${num(need.channels.length)} channels`
      + (already ? ` (${num(already)} already looked up)` : ""));
    // each answer is kept as it arrives (saved every few thousand), so a lookup that stops part-way
    // carries on from there next time instead of starting over
    let unsaved = 0;
    try {
      await lookupAll(need, postCatalog, {
        onProgress: (done, total) => {
          if (done === total || done % 5000 < 500) onStep(`Looked up ${num(done)} of ${num(total)}`);
        },
        onAnswer: async (answer) => {
          store = merge(store, answer, Date.now());
          if ((unsaved += Object.keys(answer.videos).length + Object.keys(answer.channels).length) >= 5000) {
            unsaved = 0;
            await catalogPut(key, store);
          }
        },
      });
    } finally {
      await catalogPut(key, store);
    }
  } else {
    await catalogPut(key, store);   // pruned
  }
  return view(store, ids);
}

/**
 * Catalog facts get old: refresh the ones nearing 30 days in the background, a capped number per visit, so
 * they're replaced before they expire and a rebuild rarely has to wait for the server.
 */
async function refreshCatalog(app: string): Promise<void> {
  const key = await cacheKey(app);
  const store = prune((await catalogGet(key)) ?? emptyCatalog(), Date.now());
  const due = dueForRefresh(store, { videos: Object.keys(store.videos), channels: Object.keys(store.channels) }, Date.now());
  if (!due.videos.length && !due.channels.length) return;
  const answer = await lookupAll(due, postCatalog, { parallel: 2 });   // gently: it's background work
  const latest = prune((await catalogGet(key)) ?? emptyCatalog(), Date.now());   // an import may have added to it meanwhile
  await catalogPut(key, merge(latest, answer, Date.now()));
}

/** Build the stats database from a stored history file, or reopen it from this browser's cache. */
async function build(app: string, gz: Uint8Array, onStep: (line: string) => void = () => {}): Promise<Db> {
  const SQL = await sql();
  const sha = await sha256(gz as BufferSource);
  const key = await cacheKey(app);
  const cached = await statsGet(key);
  if (cached && cached.sha === sha && Date.now() < cached.validUntil) return new Db(new SQL.Database(cached.bytes));

  const history = HistoryFile.parse(JSON.parse(new TextDecoder().decode(await pipe(gz as BlobPart, new DecompressionStream("gzip")))));
  const { catalog, oldest } = await catalogFor(key, catalogIds(history), onStep);
  onStep("Working out your stats");
  const db = buildYouTube(SQL, history, catalog, { timeZone });
  const pending = catalog.pending.videos.length + catalog.pending.channels.length;
  if (pending) onStep(`${num(pending)} titles couldn't be looked up today; they'll fill in on a later visit`);
  else await statsPut(key, { sha, validUntil: oldest + KEEP_MS, bytes: db.raw.export() });   // partial lookups aren't kept
  return db;
}

/** The app's database, or null when nothing is stored for it. */
function load(app: string): Promise<Db | null> {
  requireBrowserApp(app);
  let p = loaded.get(app);
  if (!p) {
    p = (async () => {
      const res = await fetch(`/api/history/${app}`, { credentials: "same-origin" });
      if (res.status === 404) {
        await cacheDelete(await cacheKey(app));
        return null;
      }
      if (!res.ok) throw await readError(res);
      const db = await build(app, new Uint8Array(await res.arrayBuffer()));
      refreshCatalog(app).catch(() => undefined);   // best effort: a failed refresh just runs again next visit
      return db;
    })();
    p.catch(() => loaded.delete(app));
    loaded.set(app, p);
  }
  return p;
}

async function stats(app: string, path: string, query: string): Promise<unknown> {
  const db = await load(app);
  if (!db) throw new ApiError(503, `No ${descriptor(app).name} data yet. Add it on the Add an app page.`, "no_data");
  const res = api.handle({ db, timeZone, today: todayIn(timeZone), platform: descriptor(app), personalities: PERSONALITIES },
    `/api/${path}${query ? `?${query}` : ""}`);
  if (res.status !== 200) throw new ApiError(res.status, (res.body as { detail: string }).detail);
  return res.body;
}

async function headline(app: string): Promise<Headline> {
  const db = await load(app);
  if (!db) return { has_data: false, items: 0, est_s: 0, first_date: null, last_date: null, built_at: null };
  const [n, est, first, last] = db.one("SELECT COUNT(*), SUM(CASE WHEN is_background = 1 THEN 0 ELSE est_s END), "
    + "MIN(local_date), MAX(local_date) FROM watches") ?? [];
  return { has_data: Boolean(n), items: Number(n ?? 0), est_s: Number(est ?? 0), first_date: (first as string) ?? null,
    last_date: (last as string) ?? null, built_at: db.getMeta("built_at") };
}

/** Hours per year across apps (background audio counts as zero, as on each app's overview). */
async function hubYears(apps: string[]): Promise<HubYear[]> {
  const years = new Map<number, Record<string, number>>();
  for (const app of apps.filter((a) => BROWSER_APPS.includes(a))) {
    const db = await load(app);
    if (!db) continue;
    for (const [y, est] of db.tuples("SELECT year, SUM(CASE WHEN is_background = 1 THEN 0 ELSE est_s END) FROM watches GROUP BY year")) {
      if (est) years.set(Number(y), { ...years.get(Number(y)), [app]: Number(est) });
    }
  }
  return [...years.entries()].sort((a, b) => a[0] - b[0])
    .map(([year, by]) => ({ year, est_s: Object.values(by).reduce((s, v) => s + v, 0), by_platform: by }));
}

function step(line: string): void {
  if (!job) return;
  job = { ...job, lines: [...job.lines, line] };
  if (cancelRequested) throw new Cancelled();
}

/** Takeout → minimized history file → stored for the person → stats rebuilt. Runs in the background. */
async function runImport(app: string, file: File): Promise<void> {
  try {
    step("Reading watch-history.json");
    const raw = await readWatchHistory(file);
    const parsed = parseTakeout(parseJson(raw), timeZone);
    if (!parsed.plays.length) throw new ZipRejected("No watched videos in this file. Is YouTube history turned on for your account?");
    step(`Found ${num(parsed.plays.length)} videos watched and ${num(parsed.counts.ad)} ads (searches are never kept)`);
    const h = historyFile(parsed);
    const { catalog } = await catalogFor(await cacheKey(app), catalogIds(h), step);
    step("Saving to your account");
    const gz = await pipe(new TextEncoder().encode(JSON.stringify(storedFile(h, catalog))), new CompressionStream("gzip"));
    await sendBody("PUT", `/api/history/${app}`, gz as BodyInit, "application/gzip", { "X-File-SHA256": await sha256(raw as BufferSource) });
    step("Working out your stats");
    const rebuilt = build(app, gz, step);
    loaded.set(app, rebuilt);
    await rebuilt;
    job = { ...job!, state: "done", ended: Date.now() / 1000 };
  } catch (e) {
    const cancelled = e instanceof Cancelled;
    job = { ...job!, state: cancelled ? "cancelled" : "failed", ended: Date.now() / 1000,
      error: cancelled ? null
        : e instanceof ZipRejected || e instanceof ApiError ? e.message
        : e instanceof TypeError ? "Couldn't reach the server. Check your connection, then add the file again: it carries on where it stopped."
        : "Something went wrong reading this file." };
    if (!cancelled && !(e instanceof ZipRejected || e instanceof ApiError)) console.error(e);
  }
}

function startImport(app: string, file: File): ImportJob {
  requireBrowserApp(app);
  if (job?.state === "running") throw new ApiError(409, "An import is already running.", "busy");
  cancelRequested = false;
  job = { id: String(Date.now()), app, state: "running", lines: [], error: null, started: Date.now() / 1000, ended: null, cancelling: false };
  void runImport(app, file);
  return job;
}

async function forget(app: string | null): Promise<void> {
  if (app === null) {
    loaded.clear();
    job = null;
    me = null;
    await cacheClear();
    return;
  }
  loaded.delete(app);
  if (job?.app === app) job = null;
  await cacheDelete(await cacheKey(app));
}

async function handle(req: EngineRequest): Promise<unknown> {
  switch (req.kind) {
    case "stats": return stats(req.app, req.path, req.query);
    case "headline": return headline(req.app);
    case "hub_years": return hubYears(req.apps);
    case "import": return startImport(req.app, req.file);
    case "job": return job;
    case "cancel":
      cancelRequested = true;
      if (job) job = { ...job, cancelling: true };
      return job;
    case "forget": return forget(req.app);
  }
}

self.onmessage = async (ev: MessageEvent<Envelope<EngineRequest>>) => {
  if (ev.data.csrf) setCsrfToken(ev.data.csrf);
  let body: EngineReply;
  try {
    body = { ok: true, value: await handle(ev.data.body) };
  } catch (e) {
    if (!(e instanceof ApiError)) console.error(e);
    body = e instanceof ApiError
      ? { ok: false, status: e.status, code: e.code ?? "error", detail: e.message }
      : { ok: false, status: 500, code: "engine_error", detail: "Something went wrong working out your stats." };
  }
  self.postMessage({ id: ev.data.id, body } satisfies Envelope<EngineReply>);
};
