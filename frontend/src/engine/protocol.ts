/** Messages between the page (engine/client.ts) and the stats engine Web Worker (engine/worker.ts). */

import type { WhoseDevice, WhoseTitle } from "../../../shared/src/prime/parser";

/** Something an import needs the person to choose before it carries on. */
export type Question =
  /** Which profile in a Netflix export is yours; answered with one of `options`. */
  | { kind: "profile"; prompt: string; options: string[] }
  /** Prime Video: which devices are yours and which titles weren't you; answered with JSON {devices, skip}. */
  | { kind: "prime_whose"; devices: WhoseDevice[]; titles: WhoseTitle[]; choices: { devices: string[]; skip: string[] } | null };

export interface ImportJob {
  id: string;
  app: string;
  /** Reading an export here, or checking a signed-in library on the server. */
  step: "ingest" | "sync";
  state: "running" | "done" | "failed" | "cancelled";
  lines: string[];
  error: string | null;
  started: number;
  ended: number | null;
  cancelling: boolean;
  /** Waiting for the person to choose (answered with an "answer" request). */
  question: Question | null;
}

export interface Headline {
  has_data: boolean;
  items: number;
  est_s: number;
  first_date: string | null;
  last_date: string | null;
  built_at: string | null;
}

export interface HubYear {
  year: number;
  est_s: number;
  by_platform: Record<string, number>;
}

export type EngineRequest =
  /** A stats answer: `path` and `query` as in the stats API (e.g. "top/channels", "range=2024&metric=time"). */
  | { kind: "stats"; app: string; path: string; query: string }
  | { kind: "headline"; app: string }
  | { kind: "hub_years"; apps: string[] }
  /** Read these export files here and store the history; several files where the app takes them (Netflix). */
  | { kind: "import"; app: string; files: File[] }
  /** Check a signed-in app's library on the server now (Steam), then rebuild. */
  | { kind: "sync"; app: string }
  /** The person's choice for the running import's question. */
  | { kind: "answer"; value: string }
  | { kind: "job" }
  | { kind: "cancel" }
  /** Drop what's loaded and cached: one app (its history was deleted), or everything (signed out). */
  | { kind: "forget"; app: string | null };

export type EngineReply =
  | { ok: true; value: unknown }
  | { ok: false; status: number; code: string; detail: string };

export interface Envelope<T> {
  id: number;
  body: T;
  /** The page's CSRF token, for the engine's own writes (a Web Worker can't read cookies). */
  csrf?: string;
}
