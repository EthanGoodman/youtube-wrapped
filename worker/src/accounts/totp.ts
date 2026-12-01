/**
 * Two-factor codes from an authenticator app (RFC 6238 TOTP: HMAC-SHA1, 30-second steps, 6 digits) and
 * one-time recovery codes for when the phone is lost. Same as the Python app's accounts/totp.py.
 */
import { sameString } from "./crypto";

export const STEP = 30;
export const DIGITS = 6;
const WINDOW = 1;    // also accept the step before and after (clock drift)
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";   // no 0/o, 1/l/i look-alikes

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s.toUpperCase().replace(/=+$/, "")) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("not base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** 160 random bits, base32 (what authenticator apps expect). */
export const newSecret = (): string => base32(crypto.getRandomValues(new Uint8Array(20)));

export async function codeAt(secret: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", unbase32(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer));
  const off = mac[mac.length - 1]! & 0x0f;
  const n = new DataView(mac.buffer, off, 4).getUint32(0) & 0x7fffffff;
  return String(n % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The time step the code belongs to, or null. A code whose step isn't newer than the last one used is refused
 * (no replaying a code someone watched you type).
 */
export async function verifyCode(secret: string, code: string, lastStep: number | null, now = Date.now() / 1000): Promise<number | null> {
  const digits = (code ?? "").replace(/\D/g, "");
  if (digits.length !== DIGITS) return null;
  const current = Math.floor(now / STEP);
  for (let step = current - WINDOW; step <= current + WINDOW; step++) {
    if (lastStep !== null && step <= lastStep) continue;
    if (sameString(await codeAt(secret, step), digits)) return step;
  }
  return null;
}

export function provisioningUri(secret: string, account: string, issuer = "My Media Shelf"): string {
  const q = encodeURIComponent;
  return `otpauth://totp/${q(issuer)}:${q(account)}?secret=${secret}&issuer=${q(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;
}

/** Ten codes like 'k7wq-m3xp-2fna' (about 60 bits each), shown once. Unbiased: rejection sampling. */
export function newRecoveryCodes(n = 10): string[] {
  const pick = (): string => {
    const limit = 256 - (256 % RECOVERY_ALPHABET.length);
    for (;;) {
      const b = crypto.getRandomValues(new Uint8Array(1))[0]!;
      if (b < limit) return RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]!;
    }
  };
  return Array.from({ length: n }, () => {
    const raw = Array.from({ length: 12 }, pick).join("");
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
  });
}

export const cleanRecovery = (code: string): string => [...(code ?? "").toLowerCase()].filter((ch) => RECOVERY_ALPHABET.includes(ch)).join("");
