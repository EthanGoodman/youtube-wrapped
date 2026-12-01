/** Test helpers: a real signed-in person (a users row and a session), the way the app makes them. */
import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { newToken, tokenHash } from "../src/accounts/crypto";
import type { RateLimiter } from "../src/accounts/limits";
import { AccountStore } from "../src/accounts/store";

export const LOCAL = "http://localhost:8787";

export interface SignedIn {
  userId: string;
  /** Cookies + CSRF header, as the browser sends them. */
  headers: Record<string, string>;
}

let n = 0;

export async function signIn(name = `tester${++n}`): Promise<SignedIn> {
  const store = new AccountStore(env.DB);
  const user = await store.createUser(`${name}@example.test`, name, "");
  const token = newToken();
  await store.addSession(await tokenHash(token), user.id, 3600, null);
  const csrf = newToken();
  return { userId: user.id, headers: { cookie: `mms_session=${token}; mms_csrf=${csrf}`, "x-csrf-token": csrf } };
}

/** fetch against the Worker, as `who` when given. */
export function call(path: string, init: RequestInit = {}, who?: SignedIn): Promise<Response> {
  const headers = { ...(who?.headers ?? {}), ...((init.headers as Record<string, string>) ?? {}) };
  return exports.default.fetch(`${LOCAL}${path}`, { ...init, headers });
}

/** Forget every rate-limit counter (each test starts as a fresh visitor). */
export async function resetLimits(): Promise<void> {
  for (const id of await listDurableObjectIds(env.LIMITER)) {
    await runInDurableObject(env.LIMITER.get(id), (instance: RateLimiter) => instance.reset());
  }
}
