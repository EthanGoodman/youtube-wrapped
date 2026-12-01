/**
 * Rate limits for sign-in and account actions: a sliding window per key ("login_who:alice"), with the same
 * limits as the Python app. Counted per address AND per account name typed, so one attacker can't spray
 * many accounts and many addresses can't hammer one account; the per-name counter runs whether or not the
 * account exists, so a lockout never reveals which names are real.
 *
 * Each key lives in its own Durable Object: one consistent counter worldwide, with windows of minutes to a
 * day and a reset after a successful sign-in (Cloudflare's rate-limit binding only does 10/60-second
 * approximate windows). Keys hold a hash of the address or name, never the value itself.
 */
import { DurableObject } from "cloudflare:workers";
import { ApiError } from "../errors";

export interface Limit {
  count: number;
  perS: number;
}

export const LIMITS = {
  login_ip: { count: 20, perS: 300 },
  login_who: { count: 8, perS: 900 },
  signup_ip: { count: 5, perS: 3600 },
  forgot_ip: { count: 5, perS: 3600 },
  forgot_who: { count: 3, perS: 3600 },
  verify_ip: { count: 20, perS: 3600 },
  reset_ip: { count: 10, perS: 3600 },
  reauth_who: { count: 8, perS: 900 },
  totp_who: { count: 8, perS: 900 },
  account_write: { count: 60, perS: 60 },
} satisfies Record<string, Limit>;
export type LimitName = keyof typeof LIMITS;

/** One key's window. Timestamps only, kept in the object's own storage and dropped once they're old. */
export class RateLimiter extends DurableObject<Env> {
  private hits: number[] | null = null;

  private async window(limit: Limit, now: number): Promise<number[]> {
    this.hits ??= (await this.ctx.storage.get<number[]>("hits")) ?? [];
    this.hits = this.hits.filter((t) => t > now - limit.perS * 1000);
    return this.hits;
  }

  private wait(q: number[], limit: Limit, now: number): number {
    return q.length < limit.count ? 0 : Math.max(1, Math.ceil((q[0]! + limit.perS * 1000 - now) / 1000));
  }

  /** Seconds to wait (0 = go ahead), without counting. */
  async check(limit: Limit): Promise<number> {
    const now = Date.now();
    return this.wait(await this.window(limit, now), limit, now);
  }

  /** Count one attempt; returns the wait (0 = allowed). A refused attempt isn't counted. */
  async hit(limit: Limit): Promise<number> {
    const now = Date.now();
    const q = await this.window(limit, now);
    const wait = this.wait(q, limit, now);
    if (wait) return wait;
    q.push(now);
    await this.ctx.storage.put("hits", q);
    await this.ctx.storage.setAlarm(now + limit.perS * 1000);   // clean up once the window has passed
    return 0;
  }

  async reset(): Promise<void> {
    this.hits = [];
    await this.ctx.storage.deleteAll();
  }

  async alarm(): Promise<void> {
    this.hits = [];
    await this.ctx.storage.deleteAll();
  }
}

async function stub(env: Env, name: LimitName, who: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${name}:${who}`)));
  const key = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  return env.LIMITER.get(env.LIMITER.idFromName(key));
}

export function tooMany(waitS: number): ApiError {
  const mins = Math.max(1, Math.round(waitS / 60));
  return new ApiError(429, "too_many_attempts", `Too many attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`,
    { "retry-after": String(Math.trunc(waitS) + 1) });
}

export const limits = {
  /** Count an attempt; throws 429 when over the limit. */
  async hit(env: Env, name: LimitName, who: string): Promise<void> {
    const wait = await (await stub(env, name, who)).hit(LIMITS[name]);
    if (wait) throw tooMany(wait);
  },
  /** Count an attempt; returns true when it was refused (for flows that must answer the same either way). */
  async refused(env: Env, name: LimitName, who: string): Promise<boolean> {
    return (await (await stub(env, name, who)).hit(LIMITS[name])) > 0;
  },
  /** Throws 429 when already over the limit, without counting. */
  async check(env: Env, name: LimitName, who: string): Promise<void> {
    const wait = await (await stub(env, name, who)).check(LIMITS[name]);
    if (wait) throw tooMany(wait);
  },
  async reset(env: Env, name: LimitName, who: string): Promise<void> {
    await (await stub(env, name, who)).reset();
  },
};
