/** /api/account, with the same expectations as the Python app's backend/tests/test_accounts.py. */
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeAt, STEP } from "../src/accounts/totp";
import { dailyCleanup } from "../src/cleanup";
import { LOCAL, resetLimits } from "./helpers";
import { exports } from "cloudflare:workers";

const PASSWORD = "correct horse battery staple";
const sent: { to: string; subject: string; text: string }[] = [];

/** A browser: keeps cookies, sends the CSRF token like the frontend does. */
let visitors = 0;

class Browser {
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

function lastLink(kind: "verify" | "reset"): string {
  for (let i = sent.length - 1; i >= 0; i--) {
    const m = new RegExp(`/${kind}#([A-Za-z0-9_-]+)`).exec(sent[i]!.text);
    if (m) return m[1]!;
  }
  throw new Error(`no ${kind} email`);
}

async function signUp(b: Browser, email = "alice@example.com", username = "alice", password = PASSWORD): Promise<Response> {
  return b.post("/api/account/signup", { email, username, password });
}

async function newAccount(name = "alice"): Promise<Browser> {
  const b = await new Browser().ready();
  expect((await signUp(b, `${name}@example.com`, name)).status).toBe(202);
  expect((await b.post("/api/account/verify", { token: lastLink("verify") })).status).toBe(200);
  expect((await b.post("/api/account/login", { login: name, password: PASSWORD })).status).toBe(200);
  return b;
}

beforeEach(async () => {
  sent.length = 0;
  vi.spyOn(env.EMAIL, "send").mockImplementation(async (m: unknown) => {
    const msg = m as { to: string; subject: string; text: string };
    sent.push({ to: msg.to, subject: msg.subject, text: msg.text });
    return { messageId: "x" };
  });
  // Have I Been Pwned: nothing is breached, unless the test says so
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("0000000000000000000000000000000000A:1\n"));
  await env.DB.prepare("DELETE FROM users").run();
  await env.DB.prepare("DELETE FROM audit").run();
  await resetLimits();
});
afterEach(() => vi.restoreAllMocks());

describe("signing up, confirming, logging in and out", () => {
  it("works end to end", async () => {
    const b = await new Browser().ready();
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: null });
    expect((await signUp(b)).status).toBe(202);
    expect(sent.at(-1)).toMatchObject({ to: "alice@example.com", subject: "Confirm your email for My Media Shelf" });
    expect(sent.at(-1)!.text).toContain("http://localhost:8787/verify#");
    expect((await b.post("/api/account/verify", { token: lastLink("verify") })).status).toBe(200);
    const login = await b.post("/api/account/login", { login: "Alice@Example.com", password: PASSWORD });
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({ user: { username: "alice", email_verified: true, two_factor: false } });
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: { username: "alice" } });
    expect((await b.post("/api/account/logout")).status).toBe(200);
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: null });
  });

  it("never says which part of a login was wrong", async () => {
    await newAccount();
    const b = await new Browser().ready();
    const wrongPassword = await b.post("/api/account/login", { login: "alice", password: "not the password at all" });
    const noSuchUser = await b.post("/api/account/login", { login: "nobody", password: PASSWORD });
    expect(wrongPassword.status).toBe(401);
    expect(await wrongPassword.json()).toEqual(await noSuchUser.json());
  });

  it("answers a signup with a taken email exactly like a new one, and tells the real owner", async () => {
    await newAccount();
    sent.length = 0;
    const b = await new Browser().ready();
    const res = await signUp(b, "alice@example.com", "alice2");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ detail: "Check your email to confirm your address, then log in." });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "alice@example.com", subject: "Someone tried to sign up with your email" });
  });

  it("checks what's typed", async () => {
    const b = await new Browser().ready();
    expect((await signUp(b, "not-an-email")).status).toBe(422);
    expect((await signUp(b, "a@example.com", "x")).status).toBe(422);
    expect((await signUp(b, "a@example.com", "admin")).status).toBe(409);
    expect((await signUp(b, "a@example.com", "fine_name", "too short")).status).toBe(422);
    await newAccount("bob");
    expect((await signUp(b, "b@example.com", "bob")).status).toBe(409);
  });

  it("refuses breached passwords", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(`${await sha1Suffix("an often breached phrase")}:9000\n`));
    const b = await new Browser().ready();
    const res = await signUp(b, "c@example.com", "carol", "an often breached phrase");
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining("data breach") });
  });

  it("uses each confirmation link once", async () => {
    const b = await new Browser().ready();
    await signUp(b);
    const token = lastLink("verify");
    expect((await b.post("/api/account/verify", { token })).status).toBe(200);
    expect((await b.post("/api/account/verify", { token })).status).toBe(400);
  });
});

describe("sessions", () => {
  it("need the CSRF token for every write", async () => {
    const b = await newAccount();
    expect((await b.req("POST", "/api/account/logout-everywhere", {}, { "x-csrf-token": "wrong" })).status).toBe(403);
    const fresh = new Browser();
    expect((await fresh.req("POST", "/api/account/login", { login: "alice", password: PASSWORD })).status).toBe(403);
  });

  it("start with a new id at login and end when idle or too old", async () => {
    const b = await newAccount();
    const first = b.jar.get("mms_session");
    await b.post("/api/account/login", { login: "alice", password: PASSWORD });
    expect(b.jar.get("mms_session")).not.toBe(first);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(1);

    await env.DB.prepare("UPDATE sessions SET last_seen = last_seen - 15 * 86400").run();
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: null });
    await b.post("/api/account/login", { login: "alice", password: PASSWORD });
    await env.DB.prepare("UPDATE sessions SET expires_at = 0").run();
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: null });
  });

  it("can all be ended at once", async () => {
    const a = await newAccount();
    const other = await new Browser().ready();
    await other.post("/api/account/login", { login: "alice", password: PASSWORD });
    expect((await a.post("/api/account/logout-everywhere")).status).toBe(200);
    expect(await (await other.get("/api/account/me")).json()).toMatchObject({ user: null });
  });

  it("list devices by a coarse label, never the user agent", async () => {
    const b = await newAccount();
    const list = await (await b.get("/api/account/sessions")).json() as { device: string | null; current: boolean }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.current).toBe(true);
    expect(await env.DB.prepare("SELECT name FROM pragma_table_info('sessions') WHERE name = 'user_agent'").first()).toBeNull();
  });

  it("use __Host- cookies on https", async () => {
    const b = await new Browser("https://shelf.example").ready();
    expect([...b.jar.keys()]).toEqual(["__Host-mms_csrf"]);
    const res = await b.get("/api/account/me");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("rate limits", () => {
  it("lock an account name after repeated failures, whether or not it exists", async () => {
    const b = await new Browser().ready();
    for (const login of ["ghost", "alice"]) {
      for (let i = 0; i < 8; i++) expect((await b.post("/api/account/login", { login, password: "wrong wrong wrong" })).status).toBe(401);
      const res = await b.post("/api/account/login", { login, password: "wrong wrong wrong" });
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    }
  });
});

describe("password reset", () => {
  it("says the same whether or not the account exists", async () => {
    await newAccount();
    const b = await new Browser().ready();
    const yes = await b.post("/api/account/forgot", { email: "alice@example.com" });
    const no = await b.post("/api/account/forgot", { email: "nobody@example.com" });
    expect(yes.status).toBe(202);
    expect(await yes.json()).toEqual(await no.json());
  });

  it("uses the link once and signs out everywhere", async () => {
    const a = await newAccount();
    const b = await new Browser().ready();
    await b.post("/api/account/forgot", { email: "alice@example.com" });
    const token = lastLink("reset");
    const newPw = "a different long passphrase";
    expect((await b.post("/api/account/reset", { token, password: newPw })).status).toBe(200);
    await b.ready();   // the page reloads its CSRF token after a reset signs everyone out
    expect((await b.post("/api/account/reset", { token, password: newPw })).status).toBe(400);
    expect(await (await a.get("/api/account/me")).json()).toMatchObject({ user: null });
    expect((await b.post("/api/account/login", { login: "alice", password: newPw })).status).toBe(200);
  });

  it("expires the link after 30 minutes", async () => {
    await newAccount();
    const b = await new Browser().ready();
    await b.post("/api/account/forgot", { email: "alice@example.com" });
    await env.DB.prepare("UPDATE email_tokens SET expires_at = 0").run();
    expect((await b.post("/api/account/reset", { token: lastLink("reset"), password: "a different long passphrase" })).status).toBe(400);
  });
});

describe("changing the password", () => {
  it("needs the current one and signs out other devices", async () => {
    const a = await newAccount();
    const other = await new Browser().ready();
    await other.post("/api/account/login", { login: "alice", password: PASSWORD });
    expect((await a.post("/api/account/password", { current_password: "wrong", new_password: "a brand new passphrase" })).status).toBe(401);
    expect((await a.post("/api/account/password", { current_password: PASSWORD, new_password: "a brand new passphrase" })).status).toBe(200);
    expect(await (await a.get("/api/account/me")).json()).toMatchObject({ user: { username: "alice" } });
    expect(await (await other.get("/api/account/me")).json()).toMatchObject({ user: null });
  });
});

describe("two-factor sign-in", () => {
  async function turnOn(b: Browser): Promise<{ secret: string; codes: string[] }> {
    const setup = await (await b.post("/api/account/2fa/setup")).json() as { secret: string; uri: string; qr_svg: string };
    expect(setup.uri).toMatch(/^otpauth:\/\/totp\//);
    expect(setup.qr_svg).toContain("<svg");
    const step = Math.floor(Date.now() / 1000 / STEP);
    const res = await b.post("/api/account/2fa/enable", { code: await codeAt(setup.secret, step) });
    expect(res.status).toBe(200);
    return { secret: setup.secret, codes: ((await res.json()) as { recovery_codes: string[] }).recovery_codes };
  }

  it("asks for a code after the password, refuses a replayed one, and takes a recovery code once", async () => {
    const a = await newAccount();
    const { secret, codes } = await turnOn(a);
    expect(codes).toHaveLength(10);

    const b = await new Browser().ready();
    const first = await b.post("/api/account/login", { login: "alice", password: PASSWORD });
    expect(first.status).toBe(401);
    expect(await first.json()).toMatchObject({ two_factor: true });
    const now = Math.floor(Date.now() / 1000 / STEP);
    const nextCode = await codeAt(secret, now + 1);
    expect((await b.post("/api/account/login", { login: "alice", password: PASSWORD, code: nextCode })).status).toBe(200);
    expect((await b.post("/api/account/login", { login: "alice", password: PASSWORD, code: nextCode })).status).toBe(401);

    const c = await new Browser().ready();
    expect((await c.post("/api/account/login", { login: "alice", password: PASSWORD, recovery_code: codes[0]!.toUpperCase() })).status).toBe(200);
    expect((await c.post("/api/account/login", { login: "alice", password: PASSWORD, recovery_code: codes[0] })).status).toBe(401);
    expect(sent.some((m) => m.subject.includes("recovery code"))).toBe(true);
  });

  it("keeps the secret encrypted at rest", async () => {
    const a = await newAccount();
    const { secret } = await turnOn(a);
    const row = await env.DB.prepare("SELECT totp_secret FROM users").first<{ totp_secret: number[] }>();
    expect(new TextDecoder().decode(new Uint8Array(row!.totp_secret))).not.toContain(secret);
  });

  it("needs the password typed recently before turning it on", async () => {
    const a = await newAccount();
    await env.DB.prepare("UPDATE sessions SET reauth_at = 0").run();
    const res = await a.post("/api/account/2fa/setup");
    expect(res.status).toBe(403);
    expect(res.headers.get("x-reauth")).toBe("1");
    expect((await a.post("/api/account/reauth", { password: PASSWORD })).status).toBe(200);
    expect((await a.post("/api/account/2fa/setup")).status).toBe(200);
  });
});

describe("deleting the account", () => {
  it("needs the password, then removes the user and signs out", async () => {
    const a = await newAccount();
    expect((await a.post("/api/account/delete", { password: "wrong" })).status).toBe(401);
    expect((await a.post("/api/account/delete", { password: PASSWORD })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(0);
    expect(await (await a.get("/api/account/me")).json()).toMatchObject({ user: null });
    expect(sent.at(-1)!.subject).toBe("Your My Media Shelf account was deleted");
  });
});

describe("the daily clean-up", () => {
  it("removes expired sessions and old email links, and keeps live ones", async () => {
    await newAccount();
    const live = await newAccount("bob");
    await env.DB.prepare("UPDATE sessions SET expires_at = 0 WHERE user_id = (SELECT id FROM users WHERE username = 'alice')").run();
    await env.DB.prepare("UPDATE email_tokens SET used_at = used_at - 2 * 86400").run();
    const res = await dailyCleanup(env);
    expect(res).toMatchObject({ sessions: 1, links: 2 });
    expect(await (await live.get("/api/account/me")).json()).toMatchObject({ user: { username: "bob" } });
  });
});

describe("the audit log", () => {
  it("keeps a shortened address, never the full one", async () => {
    const b = await new Browser().ready();
    await b.req("POST", "/api/account/signup", { email: "d@example.com", username: "dave", password: PASSWORD }, { "cf-connecting-ip": "203.0.113.77" });
    expect(await env.DB.prepare("SELECT ip_prefix FROM audit WHERE event = 'signup'").first("ip_prefix")).toBe("203.0.113.0/24");
  });
});

async function sha1Suffix(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().slice(5);
}
