import { describe, expect, it } from "vitest";
import { call, signIn } from "./helpers";

describe("GET /api/choices/key", () => {
  it("gives each person their own key, the same every time, and nobody else's", async () => {
    const a = await signIn();
    const b = await signIn();
    const key = async (who?: Awaited<ReturnType<typeof signIn>>) => (await (await call("/api/choices/key", {}, who)).json() as { key: string }).key;
    const k1 = await key(a);
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(await key(a)).toBe(k1);
    expect(await key(b)).not.toBe(k1);
    expect((await call("/api/choices/key")).status).toBe(401);
  });
});
