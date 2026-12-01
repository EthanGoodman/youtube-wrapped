/**
 * Secrets at rest (same scheme as the Python app's accounts/crypto.py, so values carry over):
 *  - session, email and CSRF tokens: 256 random bits, stored only as SHA-256 hashes;
 *  - 2FA secrets: AES-256-GCM with a key derived from ACCOUNTS_KEY (a Worker secret, never in the database),
 *    the user id bound in as associated data so a sealed value can't be moved to another account;
 *  - recovery codes: HMAC-SHA256 with a second derived key.
 */
const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** 256 random bits, URL-safe (sessions, email links, CSRF). */
export function newToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function tokenHash(token: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(token)));
}

/** Compare two strings without leaking where they differ. */
export function sameString(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

async function hmac(key: Uint8Array | CryptoKey, data: string): Promise<Uint8Array> {
  const k = key instanceof CryptoKey ? key
    : await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

/** The encryption and MAC keys, derived from the 32-byte ACCOUNTS_KEY (base64url) like the Python app does. */
export class Keys {
  private constructor(private readonly encKey: CryptoKey, private readonly macKey: CryptoKey) {}

  static async from(secret: string | undefined): Promise<Keys> {
    const master = secret ? fromB64url(secret.trim()) : new Uint8Array();
    if (master.length !== 32) throw new Error("ACCOUNTS_KEY must be 32 bytes, base64url");
    const encRaw = await hmac(master, "mms:encrypt");
    const macRaw = await hmac(master, "mms:mac");
    return new Keys(
      await crypto.subtle.importKey("raw", encRaw, "AES-GCM", false, ["encrypt", "decrypt"]),
      await crypto.subtle.importKey("raw", macRaw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    );
  }

  /** nonce (12 bytes) + ciphertext + tag, with `context` (the user id) bound in. */
  async seal(plaintext: string, context: string): Promise<Uint8Array> {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: enc.encode(context) }, this.encKey, enc.encode(plaintext));
    const out = new Uint8Array(12 + ct.byteLength);
    out.set(nonce);
    out.set(new Uint8Array(ct), 12);
    return out;
  }

  async open(sealed: Uint8Array, context: string): Promise<string> {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: enc.encode(context) },
      this.encKey, sealed.slice(12));
    return new TextDecoder().decode(pt);
  }

  async mac(value: string): Promise<string> {
    return hex(await hmac(this.macKey, value));
  }
}
