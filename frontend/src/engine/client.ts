/** The page's side of the stats engine: one Web Worker, request/reply by id. */
import { ApiError, csrfToken } from "../data/http";
import type { EngineReply, EngineRequest, Envelope } from "./protocol";

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (r: EngineReply) => void>();

function engine(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<Envelope<EngineReply>>) => {
      waiting.get(ev.data.id)?.(ev.data.body);
      waiting.delete(ev.data.id);
    };
  }
  return worker;
}

/** Ask the engine; its errors come back as ApiError, like the server's. */
export function ask<T>(request: EngineRequest): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, (r) => (r.ok ? resolve(r.value as T) : reject(new ApiError(r.status, r.detail, r.code))));
    engine().postMessage({ id, body: request, csrf: csrfToken() } satisfies Envelope<EngineRequest>);
  });
}
