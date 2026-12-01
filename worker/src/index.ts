/** My Media Shelf's Worker: the API (app.ts) and the daily clean-up. */
import { app } from "./app";
import { dailyCleanup } from "./youtube/catalog";

export default {
  fetch: app.fetch,

  /** Daily (wrangler.toml [triggers]): drop YouTube data past 30 days and audit rows past 90. */
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(dailyCleanup(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
