import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("api", () => {
  it("answers the health check once the database is reachable", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("gives unknown API routes a JSON 404, not the site", async () => {
    const res = await exports.default.fetch("https://shelf.test/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});
