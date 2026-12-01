/** Messages between the page (engine/client.ts) and the stats engine Web Worker (engine/worker.ts). */

export interface ImportJob {
  id: string;
  app: string;
  state: "running" | "done" | "failed" | "cancelled";
  lines: string[];
  error: string | null;
  started: number;
  ended: number | null;
  cancelling: boolean;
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
  | { kind: "import"; app: string; file: File }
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
