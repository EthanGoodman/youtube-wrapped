/// <reference lib="webworker" />
/**
 * The stats engine, in a Web Worker so the page never freezes. For each app computed in the browser
 * (engine/apps) it downloads the person's history file, has the app look titles up in the shared catalog and
 * build the stats database in memory (sql.js), and answers stats requests with the same JSON as the stats API.
 * Imports are read here too, so the raw export never leaves the browser: only the minimized history file is
 * uploaded.
 */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { BROWSER_APPS, DROPPED_CAPABILITIES } from "../../../shared/src/browser-apps";
import PLATFORMS from "../../../shared/src/generated/platforms.json";
import { HistoryFile } from "../../../shared/src/records";
import { StatsApi } from "../../../shared/src/stats/api";
import { dataBounds, UNDATED_TABLE } from "../../../shared/src/stats/common";
import { Db } from "../../../shared/src/stats/db";
import { todayIn } from "../../../shared/src/stats/py";
import { ZipRejected } from "../../../shared/src/zip";
import { ApiError, getJson, readError, sendBody, setCsrfToken } from "../data/http";
import { ENGINE_APPS } from "./apps";
import type { EngineApp } from "./apps/types";
import { cacheClear, cacheDelete, statsGet, statsPut } from "./cache";
import type { EngineReply, EngineRequest, Envelope, Headline, HubYear, ImportJob, Question } from "./protocol";
import { pipe, sha256 } from "./util";

declare const self: DedicatedWorkerGlobalScope;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

let sqlPromise: Promise<SqlJsStatic> | null = null;
const sql = () => (sqlPromise ??= initSqlJs({ locateFile: () => wasmUrl }));

const loaded = new Map<string, Promise<Db | null>>();
const api = new StatsApi();
let job: ImportJob | null = null;
let cancelRequested = false;
/** The running import's open question, answered (or cancelled) from the page. */
let pendingAnswer: { resolve: (value: string) => void; reject: (e: unknown) => void } | null = null;

class Cancelled extends Error {}

function descriptor(app: string) {
  const p = PLATFORMS.find((x) => x.id === app);
  if (!p) throw new ApiError(404, `Unknown app: ${app}`, "unknown_app");
  return { ...p, capabilities: p.capabilities.filter((c) => !DROPPED_CAPABILITIES.includes(c)) };
}

function engineApp(app: string): EngineApp {
  const e = BROWSER_APPS.includes(app) ? ENGINE_APPS[app] : undefined;
  if (!e) throw new ApiError(404, `${descriptor(app).name} isn't supported yet.`, "not_supported");
  return e;
}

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

/** Build the stats database from a stored history file, or reopen it from this browser's cache. */
async function build(app: string, gz: Uint8Array, onStep: (line: string) => void = () => {}): Promise<Db> {
  const SQL = await sql();
  const sha = await sha256(gz as BufferSource);
  const key = await cacheKey(app);
  const cached = await statsGet(key);
  if (cached && cached.sha === sha && Date.now() < cached.validUntil) return new Db(new SQL.Database(cached.bytes));

  const history = HistoryFile.parse(JSON.parse(new TextDecoder().decode(await pipe(gz as BlobPart, new DecompressionStream("gzip")))));
  if (history.app !== app) throw new ApiError(500, "The stored history belongs to another app.", "wrong_app");
  const { db, validUntil } = await engineApp(app).build(SQL, history, { key, timeZone, onStep });
  if (validUntil !== null) await statsPut(key, { sha, validUntil, bytes: db.raw.export() });
  return db;
}

/** The app's database, or null when nothing is stored for it. */
function load(app: string): Promise<Db | null> {
  const engine = engineApp(app);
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
      // best effort: a failed refresh just runs again next visit
      if (engine.refresh) engine.refresh(await cacheKey(app)).catch(() => undefined);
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
  const res = api.handle({ db, timeZone, today: todayIn(timeZone), platform: descriptor(app), personalities: engineApp(app).personalities },
    `/api/${path}${query ? `?${query}` : ""}`);
  if (res.status !== 200) throw new ApiError(res.status, (res.body as { detail: string }).detail);
  return res.body;
}

async function headline(app: string): Promise<Headline> {
  const db = await load(app);
  if (!db) return { has_data: false, items: 0, est_s: 0, first_date: null, last_date: null, built_at: null };
  const [n, est, first, last] = db.one("SELECT COUNT(*), SUM(CASE WHEN is_background = 1 THEN 0 ELSE est_s END), "
    + "MIN(local_date), MAX(local_date) FROM watches") ?? [];
  let items = Number(n ?? 0);
  let secs = Number(est ?? 0);
  let span: [string | null, string | null] = [(first as string) ?? null, (last as string) ?? null];
  if (db.hasTable(UNDATED_TABLE)) {
    // games: lifetime hours count even when no day can be given; "since" is the first real day of play
    const [un, unS] = db.one(`SELECT COUNT(*), SUM(est_s) FROM ${UNDATED_TABLE}`) ?? [];
    items += Number(un ?? 0);
    secs += Number(unS ?? 0);
    const bounds = dataBounds(db);
    if (bounds) span = bounds;
  }
  return { has_data: Boolean(items), items, est_s: secs, first_date: span[0], last_date: span[1], built_at: db.getMeta("built_at") };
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

/** The person's choice for this import, asked through the job (the page shows the question). */
function ask(question: Question): Promise<string> {
  if (cancelRequested) return Promise.reject(new Cancelled());
  job = { ...job!, question };
  return new Promise<string>((resolve, reject) => {
    pendingAnswer = { resolve, reject };
  }).finally(() => {
    pendingAnswer = null;
    if (job) job = { ...job, question: null };
  });
}

/** Export → minimized history file → stored for the person → stats rebuilt. Runs in the background. */
async function runImport(app: string, files: File[]): Promise<void> {
  try {
    const key = await cacheKey(app);
    const engine = engineApp(app);
    if (!engine.read) throw new ApiError(400, `${descriptor(app).name} is read through its sign-in, not a file.`, "not_a_file");
    const { history, sourceSha } = await engine.read(files, { key, timeZone, step, ask });
    step("Saving to your account");
    const gz = await pipe(new TextEncoder().encode(JSON.stringify(history)), new CompressionStream("gzip"));
    await sendBody("PUT", `/api/history/${app}`, gz as BodyInit, "application/gzip", { "X-File-SHA256": sourceSha });
    const rebuilt = build(app, gz, step);
    loaded.set(app, rebuilt);
    await rebuilt;
    job = { ...job!, state: "done", ended: Date.now() / 1000 };
  } catch (e) {
    finishFailed(e);
  }
}

function finishFailed(e: unknown): void {
  const cancelled = e instanceof Cancelled;
  job = { ...job!, state: cancelled ? "cancelled" : "failed", ended: Date.now() / 1000, question: null,
    error: cancelled ? null
      : e instanceof ZipRejected || e instanceof ApiError ? e.message
      : e instanceof TypeError ? "Couldn't reach the server. Check your connection, then try again: it carries on where it stopped."
      : "Something went wrong reading this file." };
  if (!cancelled && !(e instanceof ZipRejected || e instanceof ApiError)) console.error(e);
}

function startJob(app: string, kind: ImportJob["step"], run: () => Promise<void>): ImportJob {
  engineApp(app);
  if (job?.state === "running") throw new ApiError(409, "An import is already running.", "busy");
  cancelRequested = false;
  job = { id: String(Date.now()), app, step: kind, state: "running", lines: [], error: null, started: Date.now() / 1000, ended: null,
    cancelling: false, question: null };
  void run();
  return job;
}

const startImport = (app: string, files: File[]) => startJob(app, "ingest", () => runImport(app, files));

/** The server checks the person's library (their history is updated there), then the stats are rebuilt. */
async function runSync(app: string): Promise<void> {
  try {
    const engine = engineApp(app);
    if (!engine.sync) throw new ApiError(400, `${descriptor(app).name} is read from a file.`, "not_signed_in");
    await engine.sync({ key: await cacheKey(app), timeZone, step, ask });
    step("Working out your stats");
    loaded.delete(app);
    await load(app);
    job = { ...job!, state: "done", ended: Date.now() / 1000 };
  } catch (e) {
    finishFailed(e);
  }
}

function answer(value: string): ImportJob | null {
  if (!pendingAnswer) throw new ApiError(409, "Nothing is waiting for an answer.", "no_question");
  pendingAnswer.resolve(value);
  return job;
}

async function forget(app: string | null): Promise<void> {
  if (app === null || job?.app === app) pendingAnswer?.reject(new Cancelled());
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
    case "import": return startImport(req.app, req.files);
    case "answer": return answer(req.value);
    case "sync": return startJob(req.app, "sync", () => runSync(req.app));
    case "job": return job;
    case "cancel":
      cancelRequested = true;
      if (job) job = { ...job, cancelling: true };
      pendingAnswer?.reject(new Cancelled());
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
