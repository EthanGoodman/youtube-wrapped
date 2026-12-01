import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ALL_SCHEMAS, HistoryFile, Play, SCHEMA_VERSION } from "../src/records";

/** Words that must never be a field name in what we store (matched per `_`-separated word). */
const FORBIDDEN_WORDS = [
  "ip", "email", "device", "profile", "country", "city", "zip", "zipcode", "isp", "agent", "query", "search",
  "message", "comment", "name", "username", "owner", "address", "phone", "birthday", "payment", "billing",
];
/** The one allowed exception, and why: the values are HMAC-SHA256 hashes (64 hex), never names. */
const ALLOWED = new Set(["device_keys"]);

function fieldNames(schema: z.ZodType, out = new Set<string>()): Set<string> {
  if (schema instanceof z.ZodObject) {
    for (const [key, child] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
      out.add(key);
      fieldNames(child, out);
    }
  } else if (schema instanceof z.ZodArray) {
    fieldNames(schema.element as z.ZodType, out);
  } else if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) {
    fieldNames(schema.unwrap() as z.ZodType, out);
  } else if (schema instanceof z.ZodRecord) {
    fieldNames(schema.valueType as z.ZodType, out);
  } else if (schema instanceof z.ZodUnion) {
    for (const option of schema.options as z.ZodType[]) fieldNames(option, out);
  }
  return out;
}

const play = {
  app: "youtube", item_id: "dQw4w9WgXcQ", day: "2026-11-28", started_at: 1_795_000_000,
  tz_offset_min: -300, duration_s: 212, flags: ["finished"],
};
const emptyFile = {
  schema: SCHEMA_VERSION, app: "youtube", plays: [], games: [], snapshots: [], achievements: [], events: [], labels: {},
  prime_choice: null,
};

describe("stored record schemas", () => {
  it("contain no field that names or locates a person", () => {
    const offenders: string[] = [];
    for (const [schemaName, schema] of Object.entries(ALL_SCHEMAS)) {
      for (const field of fieldNames(schema)) {
        if (ALLOWED.has(field)) continue;
        if (field.split("_").some((word) => FORBIDDEN_WORDS.includes(word))) offenders.push(`${schemaName}.${field}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("actually see the fields they check (the walker isn't silently empty)", () => {
    expect(fieldNames(HistoryFile)).toContain("tz_offset_min");
    expect(fieldNames(HistoryFile)).toContain("device_keys");
    expect(fieldNames(HistoryFile)).toContain("creator"); // inside the labels map
    expect(fieldNames(HistoryFile)).toContain("brand"); // inside events
  });

  it("accept a minimal play", () => {
    expect(Play.parse(play)).toEqual(play);
  });

  it("accept a date-only play (no invented start time or length)", () => {
    expect(Play.safeParse({ ...play, started_at: null, tz_offset_min: null, duration_s: null }).success).toBe(true);
  });

  it("reject any extra key, even one nested in a list", () => {
    expect(Play.safeParse({ ...play, device: "Living room TV" }).success).toBe(false);
    expect(HistoryFile.safeParse({ ...emptyFile, plays: [{ ...play, ip_addr: "203.0.113.7" }] }).success).toBe(false);
    expect(HistoryFile.safeParse({ ...emptyFile, profile_name: "Ethan" }).success).toBe(false);
  });

  it("reject device keys that aren't hashes", () => {
    const file = { ...emptyFile, app: "prime_video", plays: [], prime_choice: { skip: [], device_keys: ["Ethan's Fire TV"] } };
    expect(HistoryFile.safeParse(file).success).toBe(false);
  });

  it("reject records from another app or Prime choices outside Prime Video", () => {
    expect(HistoryFile.safeParse({ ...emptyFile, plays: [{ ...play, app: "netflix" }] }).success).toBe(false);
    expect(HistoryFile.safeParse({ ...emptyFile, prime_choice: { skip: [], device_keys: [] } }).success).toBe(false);
  });

  it("keep millisecond start times (watch-time gaps depend on them)", () => {
    expect(Play.parse({ ...play, started_at: 1_795_000_000.123 }).started_at).toBe(1_795_000_000.123);
  });

  it("keep ads and other non-plays as events, with a title only on ad clicks", () => {
    const ad = { app: "youtube", kind: "ad", item_id: "adVideo0001", day: "2026-11-28", started_at: 1_795_000_000,
      tz_offset_min: -300, brand: "Some Brand", title: null };
    expect(HistoryFile.safeParse({ ...emptyFile, events: [ad] }).success).toBe(true);
    expect(HistoryFile.safeParse({ ...emptyFile, events: [{ ...ad, title: "Some landing page" }] }).success).toBe(false);
    expect(HistoryFile.safeParse({ ...emptyFile, events: [{ ...ad, kind: "ad_click", title: "Some landing page" }] }).success)
      .toBe(true);
  });

  it("keep labels for items the catalog can't name, and nothing else in them", () => {
    const label = { title: "A deleted video", creator_id: "UCabc", creator: "Some Channel" };
    expect(HistoryFile.safeParse({ ...emptyFile, labels: { vid00000001: label } }).success).toBe(true);
    expect(HistoryFile.safeParse({ ...emptyFile, labels: { vid00000001: { ...label, watched_by: "Ethan" } } }).success)
      .toBe(false);
  });

  it("reject a file from another schema version", () => {
    expect(HistoryFile.safeParse({ ...emptyFile, schema: SCHEMA_VERSION + 1 }).success).toBe(false);
  });
});
