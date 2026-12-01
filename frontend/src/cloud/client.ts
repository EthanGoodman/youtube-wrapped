/**
 * Cloud mode on the page side: the /api/... calls the stats pages make are answered by the engine
 * (engine.worker.ts) in this browser instead of a server. Everything else still goes to the server.
 */
import type { EngineRequest, EngineResponse } from "./protocol";

const ENGINE_GET = /^\/api\/(meta|overview|recent|top\/[^/?]+|patterns\/[^/?]+|records|milestones|evolution\/[^/?]+|ads|channel\/[^?]+|video\/[^?]+|category\/[^?]+|genre\/[^?]+|year\/[^/?]+|wrapped\/[^/?]+|platforms|hub\/years|sources)(\?|$)/;
const ENGINE_WRITE = /^\/api\/sources\/youtube(\/(upload|cancel))?$/;

/** Does the engine answer this call? */
export function inEngine(method: string, path: string): boolean {
  if (method === "GET") return ENGINE_GET.test(path) || path === "/api/account/me";
  return ENGINE_WRITE.test(path);
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (r: EngineResponse) => void>();

function engine(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<EngineResponse>) => {
      waiting.get(ev.data.id)?.(ev.data);
      waiting.delete(ev.data.id);
    };
  }
  return worker;
}

export function engineRequest(method: EngineRequest["method"], url: string, body?: Blob): Promise<EngineResponse> {
  // accounts aren't in the cloud version yet: nobody is signed in
  if (url === "/api/account/me") return Promise.resolve({ id: 0, status: 200, body: { user: null, google_available: false } });
  const id = ++seq;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    engine().postMessage({ id, method, url, body } satisfies EngineRequest);
  });
}
