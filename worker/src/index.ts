/** My Media Shelf API. Only /api/* reaches this code; everything else is the built site (wrangler.toml [assets]). */
import { currentUser } from "./auth";
import { error, json } from "./http";
import { historyRoute } from "./routes/history";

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

    if (pathname.startsWith("/api/")) return error(404, "not_found");
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
