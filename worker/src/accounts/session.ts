/**
 * Sessions (OWASP Session Management), as in the Python app:
 * - a random 256-bit id in an HttpOnly, SameSite=Lax cookie (Secure + the __Host- prefix on https), stored
 *   server-side only as a SHA-256 hash; a fresh id at every sign-in; idle (14 days) and absolute (30 days) expiry;
 * - a CSRF token in a second, readable cookie that every write must echo in the X-CSRF-Token header
 *   (another site can make the browser send the cookie but can't read it), on top of the fetch-metadata check;
 * - sensitive changes need the password typed in the last 15 minutes.
 */
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ApiError, forbidden } from "../errors";
import type { AppEnv } from "../types";
import { newToken, sameString, tokenHash } from "./crypto";
import { AccountStore, type Session, type User } from "./store";

export const IDLE_S = 14 * 86400;
export const LIFETIME_S = 30 * 86400;
export const REAUTH_S = 15 * 60;
export const CSRF_HEADER = "x-csrf-token";

const secure = (c: Context<AppEnv>) => new URL(c.req.url).protocol === "https:";
export const cookieNames = (c: Context<AppEnv>) => {
  const prefix = secure(c) ? "__Host-" : "";
  return { session: `${prefix}mms_session`, csrf: `${prefix}mms_csrf`, google: `${prefix}mms_google`, steam: `${secure(c) ? "__Secure-" : ""}mms_steam` };
};

/** Coarse device label for the "Your devices" list ("Chrome · Windows"), instead of keeping the user agent. */
export function clientLabel(ua: string | undefined): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "another system";
  return `${browser} · ${os}`;
}

/** What the audit log keeps of an address: /24 for IPv4, /48 for IPv6. */
export function ipPrefix(ip: string | undefined): string | null {
  if (!ip) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return `${ip.split(".").slice(0, 3).join(".")}.0/24`;
  if (ip.includes(":")) {
    const [head, tail] = ip.split("::");
    const left = head ? head.split(":") : [];
    const right = tail !== undefined && tail ? tail.split(":") : [];
    const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    return `${groups.slice(0, 3).map((g) => parseInt(g || "0", 16).toString(16)).join(":")}::/48`;
  }
  return null;
}

/** The caller's address: Cloudflare sets CF-Connecting-IP and strips any copy the client sent. */
export const clientIp = (c: Context<AppEnv>): string => c.req.header("cf-connecting-ip") ?? "unknown";

function setCsrf(c: Context<AppEnv>, value: string): void {
  setCookie(c, cookieNames(c).csrf, value, { path: "/", maxAge: LIFETIME_S, httpOnly: false, secure: secure(c), sameSite: "Strict" });
}

/** The CSRF token this browser has, making one if it has none (sent with GET /api/account/me). */
export function ensureCsrf(c: Context<AppEnv>): void {
  const current = getCookie(c, cookieNames(c).csrf);
  setCsrf(c, current && current.length <= 200 ? current : newToken());
}

export function checkCsrf(c: Context<AppEnv>): void {
  const sent = c.req.header(CSRF_HEADER) ?? "";
  const cookie = getCookie(c, cookieNames(c).csrf) ?? "";
  if (!sent || !cookie || sent.length > 200 || !sameString(sent, cookie)) {
    throw forbidden("csrf", "This page is out of date. Reload it and try again.");
  }
}

/** A brand-new session (never reusing one from before sign-in) and a fresh CSRF token. */
export async function startSession(c: Context<AppEnv>, user: User, how: string): Promise<void> {
  const store = new AccountStore(c.env.DB);
  const names = cookieNames(c);
  const old = getCookie(c, names.session);
  if (old) await store.endSession(await tokenHash(old));
  const token = newToken();
  await store.addSession(await tokenHash(token), user.id, LIFETIME_S, clientLabel(c.req.header("user-agent")));
  setCookie(c, names.session, token, { path: "/", maxAge: LIFETIME_S, httpOnly: true, secure: secure(c), sameSite: "Lax" });
  setCsrf(c, newToken());
  await store.audit(user.id, `login:${how}`, ipPrefix(clientIp(c)));
}

export function clearSessionCookies(c: Context<AppEnv>): void {
  const names = cookieNames(c);
  deleteCookie(c, names.session, { path: "/", secure: secure(c) });
  deleteCookie(c, names.csrf, { path: "/", secure: secure(c) });
}

/** The signed-in session and person, or null (an expired or orphaned session is ended on the way). */
export async function currentSession(c: Context<AppEnv>): Promise<{ session: Session; user: User } | null> {
  const raw = getCookie(c, cookieNames(c).session);
  if (!raw || raw.length > 200) return null;
  const store = new AccountStore(c.env.DB);
  const h = await tokenHash(raw);
  const session = await store.session(h);
  if (!session) return null;
  const now = Date.now() / 1000;
  if (now > session.expires_at || now - session.last_seen > IDLE_S) {
    await store.endSession(h);
    return null;
  }
  const user = await store.user(session.user_id);
  if (!user) {
    await store.endSession(h);
    return null;
  }
  if (now - session.last_seen > 60) await store.touch(h);   // don't write on every request
  return { session, user };
}

export function needsRecentLogin(session: Session): void {
  if (Date.now() / 1000 - session.reauth_at > REAUTH_S) {
    throw new ApiError(403, "reauth_required", "For your security, confirm your password first.", { "x-reauth": "1" });
  }
}
