/**
 * Passwords: Argon2id hashing and the rules a new password must pass (port of the Python app's
 * accounts/passwords.py, same settings and same stored format, so hashes work in both).
 *
 * OWASP Password Storage and Authentication cheat sheets:
 * - Argon2id, 19 MiB, 2 iterations, 1 lane (their minimum recommendation), 16-byte random salt, stored as
 *   the standard PHC string ($argon2id$v=19$m=19456,t=2,p=1$salt$hash). Older settings are upgraded at login.
 * - 15 to 128 characters (8 with 2FA), anything allowed, no composition rules; NFKC-normalized.
 * - Passwords seen in breaches are refused, via Have I Been Pwned's k-anonymity range API: only the first
 *   5 hex characters of the SHA-1 leave the Worker, never the password.
 */
import { argon2id } from "@noble/hashes/argon2.js";
import { b64url, sameString } from "./crypto";

export const MIN_LENGTH = 15;
export const MIN_LENGTH_WITH_2FA = 8;
export const MAX_LENGTH = 128;
const HIBP_RANGE = "https://api.pwnedpasswords.com/range/";
const PARAMS = { m: 19 * 1024, t: 2, p: 1 } as const;
const HASH_LEN = 32;
const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export class PasswordRejected extends Error {}

export const normalize = (password: string): string => password.normalize("NFKC");

const b64 = (bytes: Uint8Array) => b64url(bytes).replace(/-/g, "+").replace(/_/g, "/");
const unb64 = (s: string) => Uint8Array.from(atob(s + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

function derive(password: string, salt: Uint8Array, m: number, t: number, p: number, len: number): Uint8Array {
  return argon2id(new TextEncoder().encode(normalize(password)), salt, { m, t, p, dkLen: len });
}

export function hashPassword(password: string): string {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const h = derive(password, salt, PARAMS.m, PARAMS.t, PARAMS.p, HASH_LEN);
  return `$argon2id$v=19$m=${PARAMS.m},t=${PARAMS.t},p=${PARAMS.p}$${b64(salt)}$${b64(h)}`;
}

// checked when an account doesn't exist, so a wrong email takes as long as a wrong password
let dummy: string | null = null;

/** True when the password matches. With no stored hash (unknown account) a dummy hash is checked instead. */
export function verifyPassword(stored: string | null, password: string): boolean {
  dummy ??= hashPassword("not a real password, only here to spend the same time");
  const m = PHC.exec(stored || dummy);
  if (!m) return false;
  const [, mem, t, p, salt, want] = m;
  const expected = unb64(want!);
  const got = derive(password, unb64(salt!), Number(mem), Number(t), Number(p), expected.length);
  return sameString(b64(got), b64(expected)) && Boolean(stored);
}

export function needsRehash(stored: string): boolean {
  const m = PHC.exec(stored);
  return !m || Number(m[1]) !== PARAMS.m || Number(m[2]) !== PARAMS.t || Number(m[3]) !== PARAMS.p || unb64(m[5]!).length !== HASH_LEN;
}

/** How many times the password appears in known breaches, or null when the check couldn't run. */
export async function breachCount(password: string, fetcher: typeof fetch = fetch): Promise<number | null> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(normalize(password))));
  const sha1 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const [prefix, suffix] = [sha1.slice(0, 5), sha1.slice(5)];
  let text: string;
  try {
    const res = await fetcher(HIBP_RANGE + prefix, { headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    text = await res.text();
  } catch {
    return null;
  }
  for (const line of text.split(/\r?\n/)) {
    const [tail, count] = line.trim().split(":");
    if (tail === suffix) return Number(count) || 1;
  }
  return 0;
}

/** Throws PasswordRejected unless the password is fine. `context`: words it mustn't just repeat (email, username). */
export async function checkNewPassword(password: string, opts: { has2fa?: boolean; context?: string[]; fetcher?: typeof fetch } = {}): Promise<void> {
  const p = normalize(password);
  const length = [...p].length;
  const minimum = opts.has2fa ? MIN_LENGTH_WITH_2FA : MIN_LENGTH;
  if (length < minimum) throw new PasswordRejected(`Use at least ${minimum} characters. A few words in a row works well.`);
  if (length > MAX_LENGTH) throw new PasswordRejected(`Use at most ${MAX_LENGTH} characters.`);
  if (!p.trim()) throw new PasswordRejected("A password can't be only spaces.");
  if (new Set(p).size < 4) throw new PasswordRejected("That's too repetitive. Try a few unrelated words.");
  const squashed = p.toLowerCase().replace(/ /g, "");
  for (const word of opts.context ?? []) {
    const w = (word || "").toLowerCase().split("@")[0]!;
    if (w.length >= 3 && squashed.includes(w) && squashed.length - w.length < 8) {
      throw new PasswordRejected("Don't build your password from your email or username.");
    }
  }
  if (await breachCount(p, opts.fetcher)) {
    throw new PasswordRejected("That password has appeared in a data breach, so attackers try it first. Pick another.");
  }
}
