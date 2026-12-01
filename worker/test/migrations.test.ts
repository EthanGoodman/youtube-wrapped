import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const TABLES = [
  "api_quota",
  "audit", "blocks", "catalog", "email_tokens", "friend_requests", "friends", "game_links", "identities", "imports",
  "profiles", "recovery_codes", "sessions", "summaries", "users",
];

/** Same words as shared/test/records.test.ts: nothing that names or locates a person. */
const FORBIDDEN_WORDS = [
  "ip", "email", "device", "profile", "country", "city", "zip", "zipcode", "isp", "agent", "query", "search",
  "message", "comment", "name", "username", "owner", "address", "phone", "birthday", "payment", "billing",
];
/** Account fields the person chose or that sign-in needs, and why each is allowed. */
const ALLOWED = new Set([
  "users.email",           // login and recovery; never shown to other users
  "users.username",        // the @handle they picked
  "users.email_verified_at", // a time, not an address
  "users.username_chosen",   // a yes/no flag
  "profiles.display_name", // the name they typed for their profile
  "audit.ip_prefix",       // shortened (/24, /48) and deleted after 90 days
]);

async function columns(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?)").bind(table).all<{ name: string }>();
  return results.map((r) => r.name);
}

const now = 1_795_000_000;
const alice = "a".repeat(32);
const bob = "b".repeat(32);

async function addUser(id: string, username: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO users (id, email, username, password_hash, created_at, password_changed_at) VALUES (?, ?, ?, 'x', ?, ?)",
  ).bind(id, `${username}@example.test`, username, now, now).run();
}

describe("database tables", () => {
  it("are all there", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name <> '_cf_KV' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual(TABLES);
  });

  it("have no column that names or locates a person, except the listed account fields", async () => {
    const offenders: string[] = [];
    for (const table of TABLES) {
      for (const column of await columns(table)) {
        const id = `${table}.${column}`;
        if (ALLOWED.has(id)) continue;
        if (column.split("_").some((word) => FORBIDDEN_WORDS.includes(word))) offenders.push(id);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keep no raw user agent, full IP or Google email", async () => {
    expect(await columns("sessions")).not.toContain("user_agent");
    expect(await columns("audit")).not.toContain("ip");
    expect(await columns("identities")).not.toContain("email");
  });

  it("delete everything tied to a user when the user is deleted", async () => {
    await addUser(alice, "alice");
    await addUser(bob, "bob");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)").bind(alice, now),
      env.DB.prepare("INSERT INTO sessions VALUES ('h', ?, ?, ?, ?, ?, 'Chrome · Windows')").bind(alice, now, now, now, now),
      env.DB.prepare("INSERT INTO friends VALUES (?, ?, ?)").bind(alice, bob, now),
      env.DB.prepare("INSERT INTO imports (user_id, app, imported_at, rows, route) VALUES (?, 'youtube', ?, 5, 'export')").bind(alice, now),
      env.DB.prepare("INSERT INTO summaries VALUES (?, 'youtube', 'lifetime', '{}', ?)").bind(alice, now),
      env.DB.prepare("INSERT INTO game_links (user_id, app, account_id, time_zone, linked_at, next_sync) VALUES (?, 'steam', '76561197960287930', 'UTC', ?, ?)").bind(alice, now, now),
    ]);

    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(alice).run();

    for (const [table, column] of [["profiles", "user_id"], ["sessions", "user_id"], ["friends", "a"], ["imports", "user_id"],
      ["summaries", "user_id"], ["game_links", "user_id"]] as const) {
      const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(alice).first<{ n: number }>();
      expect(row?.n, table).toBe(0);
    }
    expect(await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(bob).first()).not.toBeNull();
  });

  it("refuse rows for users that don't exist", async () => {
    await expect(
      env.DB.prepare("INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)").bind("c".repeat(32), now).run(),
    ).rejects.toThrow();
  });
});
