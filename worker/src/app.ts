/**
 * The HTTP app. Only /api/* reaches it (wrangler.toml [assets] run_worker_first); everything else is the
 * built site, served by Cloudflare straight from the assets.
 */
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { ApiError, notFound } from "./errors";
import { noStore, sameOrigin } from "./middleware";
import { account } from "./routes/account";
import { apps } from "./routes/apps";
import { catalog } from "./routes/catalog";
import { choices } from "./routes/choices";
import { history } from "./routes/history";
import { gamesRoute } from "./routes/games";
import { music } from "./routes/music";
import { steam } from "./routes/steam";
import { tmdb } from "./routes/tmdb";
import type { AppEnv } from "./types";

export const app = new Hono<AppEnv>().basePath("/api");

app.use(secureHeaders(), noStore, sameOrigin);

app.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});
/** Which build of the site this Worker serves, so an open tab running an older one knows to reload. */
app.get("/build", async (c) => {
  const page = await c.env.ASSETS.fetch(new URL("/index.html", c.req.url));
  const build = /\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(await page.text())?.[0] ?? null;
  return c.json({ build });
});
app.route("/account", account);
app.route("/apps", apps);
app.route("/history", history);
app.route("/catalog/tmdb", tmdb);
app.route("/catalog/music", music);
app.route("/catalog/games", gamesRoute);
app.route("/steam", steam);
app.route("/catalog", catalog);
app.route("/choices", choices);

app.notFound(() => {
  throw notFound();
});

app.onError((err, c) => {
  if (err instanceof ApiError) {
    for (const [k, v] of Object.entries(err.headers)) c.header(k, v);
    return c.json({ error: err.code, detail: err.detail }, err.status);
  }
  console.error("unhandled error", err instanceof Error ? err.name : "unknown");  // never the message: it may hold data
  return c.json({ error: "server_error", detail: "Something went wrong on our side. Try again." }, 500);
});
