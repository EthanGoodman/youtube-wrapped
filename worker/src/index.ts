/** My Media Shelf's Worker: the API (app.ts), the daily clean-up and the hourly game-library checks. */
import { app } from "./app";
import { dailyCleanup } from "./cleanup";
import { nightlySteam } from "./steam/sync";

/** wrangler.toml [triggers]: the daily clean-up, and hourly the linked libraries due their nightly check. */
const CLEANUP_CRON = "17 9 * * *";   // (the entry module may only export handlers)

export { RateLimiter } from "./accounts/limits";

export default {
  fetch: app.fetch,

  async scheduled(controller, env, ctx): Promise<void> {
    if (controller.cron === CLEANUP_CRON) ctx.waitUntil(dailyCleanup(env).then(() => undefined));
    else ctx.waitUntil(nightlySteam(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
