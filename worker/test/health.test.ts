import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { LOCAL, signIn, type SignedIn } from "./helpers";

describe("api", () => {
  it("answers the health check once the database is reachable", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("gives unknown API routes a JSON 404 in the one error shape", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found", detail: "Not found." });
  });

  it("says which build of the site it serves", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/build");
    expect(res.status).toBe(200);
    const { build } = await res.json<{ build: string | null }>();
    expect(build === null || /^\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(build)).toBe(true);
  });

  it("sends the standard security headers", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
  });
});

describe("cross-site writes", () => {
  let me: SignedIn;
  beforeAll(async () => {
    me = await signIn();
  });
  const del = (headers: Record<string, string>) =>
    exports.default.fetch(`${LOCAL}/api/history/youtube`, { method: "DELETE", headers: { ...me.headers, ...headers } });

  it("are refused when the browser says the request came from another site", async () => {
    const res = await del({ "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "cross_site" });
    expect((await del({ "sec-fetch-site": "same-site" })).status).toBe(403);
  });

  it("are refused when the Origin is another site", async () => {
    expect((await del({ origin: "https://evil.example" })).status).toBe(403);
  });

  it("go through from the site itself, and from non-browser clients", async () => {
    expect((await del({ "sec-fetch-site": "same-origin", origin: LOCAL })).status).toBe(200);
    expect((await del({})).status).toBe(200);
  });

  it("refuse cross-site reads too, except a top-level navigation", async () => {
    const get = (headers: Record<string, string>) =>
      exports.default.fetch(`${LOCAL}/api/history`, { headers: { ...me.headers, ...headers } });
    expect((await get({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" })).status).toBe(403);
    expect((await get({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).status).toBe(200);
    expect((await get({ "sec-fetch-site": "same-origin" })).status).toBe(200);
  });
});
