/** Messages between the page and the cloud engine (engine.worker.ts). */
import type { Job } from "../api";

export type { Job };

export interface EngineRequest {
  id: number;
  method: "GET" | "POST" | "DELETE";
  url: string;
  body?: Blob;
}

export interface EngineResponse {
  id: number;
  status: number;
  body: unknown;
}
