/** My Media Shelf's Worker: the API (app.ts) and the daily clean-up. */
import { app } from "./app";
import { dailyCleanup } from "./cleanup";

export { RateLimiter } from "./accounts/limits";

export default {
  fetch: app.fetch,

  /** Daily (wrangler.toml [triggers]): see cleanup.ts. */
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(dailyCleanup(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
