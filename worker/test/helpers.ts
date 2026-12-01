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

/** A browser: keeps cookies, sends the CSRF token like the frontend does. */
let visitors = 0;

export class Browser {
  jar = new Map<string, string>();
  /** Each browser is a different visitor (its own address, as Cloudflare reports it). */
  readonly ip = `198.51.100.${++visitors % 250}`;
  constructor(readonly base = LOCAL) {}

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const h: Record<string, string> = { "cf-connecting-ip": this.ip, ...headers };
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const csrf = this.jar.get("mms_csrf") ?? this.jar.get("__Host-mms_csrf");
    if (csrf && !("x-csrf-token" in h)) h["x-csrf-token"] = csrf;
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await exports.default.fetch(`${this.base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual" });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const [name, value] = pair!.split("=") as [string, string];
      if (attrs.some((a) => /max-age=0/i.test(a)) || value === "") this.jar.delete(name.trim());
      else this.jar.set(name.trim(), value);
    }
    return res;
  }
  get = (path: string) => this.req("GET", path);
  post = (path: string, body: unknown = {}) => this.req("POST", path, body);
  async ready(): Promise<this> {
    await this.get("/api/account/me");
    return this;
  }
}
