/**
 * Asking the Worker's catalog about many names in batches it accepts. Each answer may hand some back as `pending`
 * (that request's budget of outside calls ran out, or a service is rate-limiting): they're asked again until
 * everything is answered or the server stops making progress.
 */
import { type RetryOptions, withRetry } from "./retry";

export interface BatchSpec<Req, Ans> {
  /** The request cut into batches the Worker accepts. */
  split(req: Req): Req[];
  size(req: Req): number;
  /** An answer with nothing in it. */
  empty(): Ans;
  /** Add an answer's facts (not its pending part) into `into`. */
  merge(into: Ans, answer: Ans): void;
  pendingOf(answer: Ans): Req;
  /** Record names left unanswered in the result's pending part. */
  leave(into: Ans, req: Req): void;
}

export interface BatchOptions<Ans> extends Pick<RetryOptions, "attempts" | "sleep"> {
  onProgress?: (done: number, total: number) => void;
  /** Each answer as it arrives (so a long lookup that stops part-way keeps what it already got). */
  onAnswer?: (answer: Ans) => void | Promise<void>;
  parallel?: number;
  /** Rounds in a row where a batch came back with nothing answered before it's left pending. */
  stalls?: number;
  /** Waiting before asking again about a batch that came back with nothing answered (a service is busy). */
  stallWaitMs?: number;
}

/**
 * Everything the server knows about this request, merged. A request that fails temporarily is tried again; one
 * that still fails throws. Names the server kept handing back unanswered are left pending.
 */
export async function lookupInBatches<Req, Ans>(req: Req, post: (b: Req) => Promise<Ans>, spec: BatchSpec<Req, Ans>,
  opts: BatchOptions<Ans> = {}): Promise<Ans> {
  const { onProgress = () => {}, onAnswer, parallel = 3, stalls = 3, stallWaitMs = 0, attempts, sleep } = opts;
  const out = spec.empty();
  const queue = spec.split(req).map((b) => ({ b, stalled: 0 }));
  const total = spec.size(req);
  let done = 0;
  let failed: unknown = null;
  const wait = sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const worker = async () => {
    while (queue.length && !failed) {
      const { b, stalled } = queue.shift()!;
      if (stalled && stallWaitMs) await wait(stallWaitMs * stalled);
      let r: Ans;
      try {
        r = await withRetry(() => post(b), { attempts, sleep, stop: () => failed !== null });
      } catch (e) {
        failed ??= e;
        return;
      }
      spec.merge(out, r);
      await onAnswer?.(r);
      const pending = spec.pendingOf(r);
      const left = spec.size(pending);
      done += spec.size(b) - left;
      onProgress(done, total);
      if (!left) continue;
      if (left < spec.size(b)) queue.push({ b: pending, stalled: 0 });
      else if (stalled + 1 < stalls) queue.push({ b: pending, stalled: stalled + 1 });
      else spec.leave(out, pending);
    }
  };
  // workers stop when the queue is momentarily empty while others still hold a batch that may come back
  // pending; loop until nothing is left
  while (queue.length && !failed) {
    await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
  }
  if (failed) throw failed;
  return out;
}

/** `items` in pieces of at most `n`. */
export function chunks<T>(items: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}
