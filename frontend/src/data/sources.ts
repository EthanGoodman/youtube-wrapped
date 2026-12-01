/**
 * Add an app: each app's import status and the actions on it. On the Python app these are its /api/sources
 * jobs (upload, fetch, look up details, sync). On the Worker an import happens in this browser (the stats
 * engine reads the export, uploads only the minimized history, then rebuilds the stats), and deleting removes
 * the stored history.
 */
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { BROWSER_APPS } from "../../../shared/src/browser-apps";
import PLATFORMS from "../../../shared/src/generated/platforms.json";
import type { Headline, ImportJob, Question } from "../engine/protocol";
import { storedApps } from "./apps";
import { type ApiError, getJson, sendJson, uploadFile } from "./http";

export interface Job {
  id: string;
  platform: string;
  step: "ingest" | "build" | "enrich" | "fetch" | "sync";
  state: "running" | "done" | "failed" | "cancelled";
  lines: string[];
  error: string | null;
  started: number;
  ended: number | null;
  cancelling: boolean;
  /** The import is waiting for the person to choose (the hosted site's imports only). */
  question?: Question | null;
}

export interface DataSource {
  id: string;
  name: string;
  family: string;
  auth: "file" | "api_key" | "cookie" | "oauth" | "extension" | "server";
  official: boolean;
  export_steps: string[];
  export_wait: string;
  folder: string;
  secrets: { name: string; label: string; set: boolean; where: string | null }[];
  can: { upload: boolean; fetch: boolean; enrich: boolean; sync: boolean };
  sync: { every: number; paused: boolean; auto_paused: boolean; failures: number; last_ok: number | null;
          last_error: string | null; next_due: number | null } | null;
  status: { has_data: boolean; rows: number; first_date: string | null; last_date: string | null;
            built_at: string | null; files: number };
  job: Job | null;
}

export interface Sources {
  keychain: string;
  developer?: boolean;
  sources: DataSource[];
}

const engine = () => import("../engine/client");

const asJob = (j: ImportJob): Job => ({ id: j.id, platform: j.app, step: "ingest", state: j.state, lines: j.lines, error: j.error,
  started: j.started, ended: j.ended, cancelling: j.cancelling, question: j.question });

const stamp = (epoch: number | undefined) => (epoch === undefined ? null : new Date(epoch * 1000).toISOString());

/** On the Worker: the apps this browser can import, with what's stored and any import in progress. */
async function workerSources(qc: QueryClient): Promise<Sources> {
  const { ask } = await engine();
  const [stored, job] = await Promise.all([storedApps(qc), ask<ImportJob | null>({ kind: "job" })]);
  const has = new Map(stored.map((a) => [a.app, a]));
  const sources = await Promise.all(BROWSER_APPS.map(async (id): Promise<DataSource> => {
    const p = PLATFORMS.find((x) => x.id === id)!;
    // dates come from the stats, which may still be building (or failing to): the page works without them
    const h = has.has(id) && job?.state !== "running" ? await ask<Headline>({ kind: "headline", app: id }).catch(() => null) : null;
    return {
      id, name: p.name, family: p.family, auth: "file", official: true, export_steps: p.export_steps, export_wait: p.export_wait,
      folder: "", secrets: [], can: { upload: true, fetch: false, enrich: false, sync: false }, sync: null,
      status: { has_data: has.has(id), rows: has.get(id)?.rows ?? 0, first_date: h?.first_date ?? null,
        last_date: h?.last_date ?? null, built_at: h?.built_at ?? stamp(has.get(id)?.imported_at), files: 0 },
      job: job?.app === id ? asJob(job) : null,
    };
  }));
  return { keychain: "", sources };
}

/** Every importable app with its status; polls every second while a job runs. */
export function useSources() {
  const qc = useQueryClient();
  return useQuery<Sources, ApiError>({
    queryKey: ["sources"],
    queryFn: () => (__ON_WORKER__ ? workerSources(qc) : getJson<Sources>("/api/sources")),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.sources.some((s) => s.job?.state === "running") ? 1000 : false),
  });
}

/**
 * Add export files (several where the app takes them, e.g. a Netflix CSV per account). On the Worker they're
 * read here and only the minimized history is uploaded.
 */
export async function uploadSource(id: string, files: File[], onProgress: (fraction: number) => void): Promise<void> {
  if (__ON_WORKER__) {
    const { ask } = await engine();
    await ask({ kind: "import", app: id, files });
    onProgress(1);
    return;
  }
  for (const [i, file] of files.entries()) {
    await uploadFile(`/api/sources/${id}/upload`, file, (f) => onProgress((i + f) / files.length));
  }
}

/** Answer the running import's question (e.g. which profile is yours). */
export async function answerImport(value: string): Promise<void> {
  const { ask } = await engine();
  await ask({ kind: "answer", value });
}

/** Delete everything stored for an app. */
export async function deleteSource(id: string): Promise<void> {
  if (__ON_WORKER__) {
    await sendJson("DELETE", `/api/history/${id}`);
    const { ask } = await engine();
    await ask({ kind: "forget", app: id });
    return;
  }
  await sendJson("DELETE", `/api/sources/${id}`);
}

/** Delete every app's data (the account stays). */
export async function deleteAllAppData(): Promise<void> {
  if (__ON_WORKER__) {
    await sendJson("DELETE", "/api/history");
    const { ask } = await engine();
    await ask({ kind: "forget", app: null });
    return;
  }
  await sendJson("DELETE", "/api/sources");
}

export async function cancelSourceJob(id: string): Promise<void> {
  if (__ON_WORKER__) {
    const { ask } = await engine();
    await ask({ kind: "cancel" });
    return;
  }
  await sendJson("POST", `/api/sources/${id}/cancel`);
}

/** Python app only: fetch, import again, look up details, sync now. */
export const runSourceStep = (id: string, step: Job["step"]) => sendJson("POST", `/api/sources/${id}/run/${step}`);
/** Python app only: pause or resume automatic syncing. */
export const setSyncPaused = (id: string, paused: boolean) => sendJson("POST", `/api/sources/${id}/sync/${paused ? "pause" : "resume"}`);
