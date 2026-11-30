/** My Media Shelf API. Only /api/* reaches this code; everything else is the built site (wrangler.toml [assets]). */
import { currentUser } from "./auth";
import { error, json } from "./http";
import { catalogRoute } from "./routes/catalog";
import { historyRoute } from "./routes/history";
import { dailyCleanup } from "./youtube/catalog";

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return json({ ok: true });
      } catch {
        return json({ ok: false }, 503);
      }
    }

    const history = /^\/api\/history(?:\/([^/]+))?\/?$/.exec(pathname);
    if (history) {
      const userId = await currentUser(request, env);
      if (!userId) return error(401, "sign_in_required");
      return historyRoute(request, env, userId, history[1] ?? "");
    }

    const catalog = /^\/api\/catalog\/([^/]+)\/?$/.exec(pathname);
    if (catalog) {
      if (!(await currentUser(request, env))) return error(401, "sign_in_required");
      return catalogRoute(request, env, catalog[1]!);
    }

    if (pathname.startsWith("/api/")) return error(404, "not_found");
    return env.ASSETS.fetch(request);
  },

  /** Daily (wrangler.toml [triggers]): drop YouTube data past 30 days and audit rows past 90. */
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(dailyCleanup(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
