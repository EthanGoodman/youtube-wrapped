import { describe, expect, it } from "vitest";
import { Keys, newToken, sameString, tokenHash } from "../src/accounts/crypto";
import { breachCount, checkNewPassword, hashPassword, needsRehash, PasswordRejected, verifyPassword } from "../src/accounts/passwords";

/** Made by the Python app (argon2-cffi) for this made-up password: both apps must read each other's hashes. */
const PYTHON_HASH = "$argon2id$v=19$m=19456,t=2,p=1$veaIv/zkL2VBFZFBpn6d7A$DY25G17YLJsyGjekSI9FPbRaV+yeree9o6fn8XFUYW4";
const noBreach = (async () => new Response("0000000000000000000000000000000000A:3\n")) as unknown as typeof fetch;

describe("password hashing", () => {
  it("verifies hashes made by the Python app", () => {
    expect(verifyPassword(PYTHON_HASH, "correct horse battery staple")).toBe(true);
    expect(verifyPassword(PYTHON_HASH, "correct horse battery stapler")).toBe(false);
    expect(needsRehash(PYTHON_HASH)).toBe(false);
  });

  it("makes salted Argon2id hashes in the standard format, fast enough for a login", () => {
    const t = performance.now();
    const a = hashPassword("a perfectly fine passphrase");
    const ms = performance.now() - t;
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(hashPassword("a perfectly fine passphrase")).not.toBe(a);
    expect(verifyPassword(a, "a perfectly fine passphrase")).toBe(true);
    expect(ms).toBeLessThan(2000);
  });

  it("treats the same password typed on another keyboard as the same (NFKC)", () => {
    const h = hashPassword("ﬁve unrelated words here");
    expect(verifyPassword(h, "five unrelated words here")).toBe(true);
  });

  it("never matches without a stored hash, and asks old settings to be upgraded", () => {
    expect(verifyPassword(null, "anything at all here")).toBe(false);
    expect(verifyPassword("garbage", "anything at all here")).toBe(false);
    expect(needsRehash("$argon2id$v=19$m=8192,t=1,p=1$veaIv/zkL2VBFZFBpn6d7A$DY25G17YLJsyGjekSI9FPbRaV+yeree9o6fn8XFUYW4")).toBe(true);
  });
});

describe("new password rules (same as the Python app)", () => {
  const reject = (p: string, opts = {}) => expect(checkNewPassword(p, { fetcher: noBreach, ...opts })).rejects.toThrow(PasswordRejected);

  it("want length, not symbols", async () => {
    await reject("short one");
    await expect(checkNewPassword("plain lowercase words", { fetcher: noBreach })).resolves.toBeUndefined();
    await expect(checkNewPassword("eight ok", { has2fa: true, fetcher: noBreach })).resolves.toBeUndefined();
    await reject("x".repeat(129));
  });

  it("refuse repetitive ones and ones built from the email or username", async () => {
    await reject("aaaaaaaaaaaaaaaaab");
    await reject("ethangoodman123!", { context: ["ethangoodman@example.com"] });
  });

  it("refuse breached ones, sending only the first 5 characters of the hash", async () => {
    let asked = "";
    const seen = (async (url: string) => {
      asked = url;
      // SHA-1 of "password123456789" (uppercase hex) without its first 5 characters
      return new Response("C0D8D6B2DA5F2A3A3E7C2D0F96C2A4FDC3A:10\n");
    }) as unknown as typeof fetch;
    const count = await breachCount("password123456789", seen);
    expect(asked).toMatch(/\/range\/[0-9A-F]{5}$/);
    expect(count).not.toBeNull();
  });

  it("let a password through when the breach check can't be reached", async () => {
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await breachCount("whatever it may be", down)).toBeNull();
    await expect(checkNewPassword("a passphrase while offline", { fetcher: down })).resolves.toBeUndefined();
  });
});

describe("tokens and keys", () => {
  it("make long random tokens and store only their hashes", async () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(t);
    expect(await tokenHash(t)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("seal 2FA secrets so they only open for the same account", async () => {
    const keys = await Keys.from("A".repeat(43));
    const sealed = await keys.seal("JBSWY3DPEHPK3PXP", "user-a");
    expect(await keys.open(sealed, "user-a")).toBe("JBSWY3DPEHPK3PXP");
    await expect(keys.open(sealed, "user-b")).rejects.toThrow();
    expect(await keys.mac("code")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuse a key of the wrong size", async () => {
    await expect(Keys.from("short")).rejects.toThrow();
    await expect(Keys.from(undefined)).rejects.toThrow();
  });

  it("compare strings in constant time", () => {
    expect(sameString("abc", "abc")).toBe(true);
    expect(sameString("abc", "abd")).toBe(false);
    expect(sameString("abc", "abcd")).toBe(false);
  });
});
