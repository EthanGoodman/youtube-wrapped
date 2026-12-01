/** Continue with Google, against a fake Google token endpoint (same cases as the Python app's tests). */
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { b64url, Keys } from "../src/accounts/crypto";
import * as google from "../src/accounts/google";
import { Browser, resetLimits } from "./helpers";

const CLIENT = "test-client.apps.example";
const PASSWORD = "correct horse battery staple";
let idClaims: (nonce: string) => Record<string, unknown>;

function idToken(claims: Record<string, unknown>): string {
  const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`;
}

/** Go through Google: start, (Google's page), callback. Returns the final redirect. */
async function viaGoogle(b: Browser, start = "/api/account/google/start"): Promise<Response> {
  const res = await b.get(start);
  expect(res.status).toBe(303);
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe("https://accounts.google.com");
  const nonce = to.searchParams.get("nonce")!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ id_token: idToken(idClaims(nonce)) });
    return new Response("0000000000000000000000000000000000A:1\n");   // Have I Been Pwned
  });
  return b.get(`/api/account/google/callback?code=the-code&state=${to.searchParams.get("state")}`);
}

const sent: string[] = [];
beforeEach(async () => {
  sent.length = 0;
  vi.spyOn(env.EMAIL, "send").mockImplementation(async (m: unknown) => {
    sent.push((m as { subject: string }).subject);
    return { messageId: "x" };
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("0000000000000000000000000000000000A:1\n"));
  idClaims = (nonce) => ({ iss: "https://accounts.google.com", aud: CLIENT, exp: Date.now() / 1000 + 600, nonce,
    email: "Grace@Example.com", email_verified: true, sub: "google-123" });
  await env.DB.prepare("DELETE FROM users").run();
  await resetLimits();
});
afterEach(() => vi.restoreAllMocks());

describe("Continue with Google", () => {
  it("signs a new person up, asks them for a username, and signs them back in later", async () => {
    const b = await new Browser().ready();
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ google_available: true });
    const res = await viaGoogle(b);
    expect(res.headers.get("location")).toBe("/welcome");
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({
      user: { email: "grace@example.com", username: "grace", email_verified: true, google: true, has_password: false, needs_username: true },
    });
    expect((await b.post("/api/account/username", { username: "grace" })).status).toBe(200);   // keeping the suggestion counts
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: { needs_username: false } });

    const again = await new Browser().ready();
    expect((await viaGoogle(again)).headers.get("location")).toBe("/");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(1);
  });

  it("checks Google's answer", async () => {
    for (const bad of [{ aud: "someone-else" }, { iss: "https://evil.example" }, { email_verified: false }, { exp: 1 }]) {
      const base = idClaims;
      idClaims = (nonce) => ({ ...base(nonce), ...bad });
      const res = await viaGoogle(await new Browser().ready());
      expect(res.headers.get("location")).toMatch(/^\/login\?msg=/);
      idClaims = base;
    }
    const base = idClaims;
    idClaims = (nonce) => ({ ...base(nonce), nonce: `${nonce}x` });
    expect((await viaGoogle(await new Browser().ready())).headers.get("location")).toMatch(/^\/login\?msg=/);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(0);
  });

  it("only accepts the answer in the browser that started the sign-in", async () => {
    const a = await new Browser().ready();
    const start = await a.get("/api/account/google/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const other = await new Browser().ready();
    const res = await other.get(`/api/account/google/callback?code=x&state=${state}`);
    expect(res.headers.get("location")).toMatch(/^\/login\?msg=.*browser/);
  });

  it("never takes over an existing account with the same email", async () => {
    const b = await new Browser().ready();
    await b.post("/api/account/signup", { email: "grace@example.com", username: "gracehopper", password: PASSWORD });
    const res = await viaGoogle(await new Browser().ready());
    expect(res.headers.get("location")).toMatch(/^\/login\?msg=.*already/);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM identities").first("n")).toBe(0);
  });

  it("can be connected from settings and disconnected once there's a password", async () => {
    const b = await new Browser().ready();
    await b.post("/api/account/signup", { email: "grace@example.com", username: "gracehopper", password: PASSWORD });
    expect((await b.post("/api/account/login", { login: "gracehopper", password: PASSWORD })).status).toBe(200);
    expect((await viaGoogle(b, "/api/account/google/start?link=1")).headers.get("location")).toMatch(/^\/account\?msg=Google%20is%20connected/);
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: { google: true } });
    expect(sent).toContain("My Media Shelf: A Google account was connected");
    expect((await b.post("/api/account/google/unlink")).status).toBe(200);
    expect(await (await b.get("/api/account/me")).json()).toMatchObject({ user: { google: false } });
  });

  it("starts on the site's own address", async () => {
    const b = await new Browser("http://127.0.0.1:8787").ready();
    const res = await b.get("/api/account/google/start");
    expect(res.headers.get("location")).toBe("http://localhost:8787/api/account/google/start");
  });

  it("isn't offered without a Google client", async () => {
    await expect(google.start({ ...env, GOOGLE_CLIENT_ID: undefined }, await Keys.from(env.ACCOUNTS_KEY), null)).rejects.toThrow(google.GoogleError);
  });
});
