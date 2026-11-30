/**
 * Who is making a request. Real accounts (sessions, passwords, 2FA) are ported in a later step; until
 * then the only user is a local development stand-in, and it exists only when BOTH:
 *   - `npm run dev` started the Worker with ENVIRONMENT=development and a DEV_USER_ID, and
 *   - the request is addressed to localhost.
 * The deployed Worker has ENVIRONMENT=production (wrangler.toml), so every history route answers 401.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const USER_ID = /^[0-9a-f]{32}$/;

export async function currentUser(request: Request, env: Env): Promise<string | null> {
  if (env.ENVIRONMENT !== "development" || !env.DEV_USER_ID || !USER_ID.test(env.DEV_USER_ID)) return null;
  if (!LOCAL_HOSTS.has(new URL(request.url).hostname)) return null;
  const now = Date.now() / 1000;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (id, email, username, password_hash, created_at, password_changed_at) " +
      "VALUES (?, 'dev@localhost.invalid', 'dev', '!', ?, ?)",
  ).bind(env.DEV_USER_ID, now, now).run();
  return env.DEV_USER_ID;
}
