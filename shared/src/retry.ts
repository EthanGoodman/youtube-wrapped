/** Trying a server request again when it failed for a reason that passes (network, rate limit, server error). */

/** A network error, "too many requests" or a server-side failure: worth trying again shortly. */
export function isTemporary(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status === "number") return status === 0 || status === 408 || status === 429 || status >= 500;
  return e instanceof TypeError;   // fetch's own network failures
}

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface RetryOptions {
  /** Tries before giving up; only temporary failures are tried again. */
  attempts?: number;
  /** Waiting between tries (replaced in tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Stop trying again (e.g. another request already failed for good). */
  stop?: () => boolean;
}

/** `fn`, tried again 1 s, 2 s, 4 s … apart (with jitter) while it fails temporarily. */
export async function withRetry<T>(fn: () => Promise<T>, { attempts = 5, sleep = defaultSleep, stop = () => false }: RetryOptions = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= attempts || !isTemporary(e) || stop()) throw e;
      await sleep(1000 * 2 ** (attempt - 1) * (0.75 + Math.random() / 2));
    }
  }
}
