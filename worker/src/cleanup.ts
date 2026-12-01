/**
 * The daily clean-up (wrangler.toml [triggers]): nothing is kept longer than its stated limit.
 *  - catalog rows from YouTube, TMDB and music lookups: 30 days (YouTube API terms; the others are refreshed as often)
 *  - audit rows: 90 days
 *  - API quota counters: a week
 *  - sessions past their idle or absolute expiry, and email links a day after they expired or were used
 */
import { IDLE_S } from "./accounts/session";
import { KEEP_SECONDS, quotaDay } from "./youtube/catalog";

export async function dailyCleanup(env: Env, now = Date.now() / 1000) {
  const [catalog, audit, , sessions, links] = await env.DB.batch([
    env.DB.prepare("DELETE FROM catalog WHERE app IN ('youtube', 'tmdb', 'spotify') AND updated_at < ?").bind(now - KEEP_SECONDS),
    env.DB.prepare("DELETE FROM audit WHERE at < ?").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM api_quota WHERE day < ?").bind(quotaDay(now - 7 * 86400)),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ? OR last_seen < ?").bind(now, now - IDLE_S),
    env.DB.prepare("DELETE FROM email_tokens WHERE expires_at < ? OR used_at < ?").bind(now - 86400, now - 86400),
  ]);
  return { catalog: catalog!.meta.changes, audit: audit!.meta.changes, sessions: sessions!.meta.changes, links: links!.meta.changes };
}
