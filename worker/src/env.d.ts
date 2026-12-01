declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FILES: R2Bucket;
    ASSETS: Fetcher;
    /** "production" unless `npm run dev` says "development". */
    ENVIRONMENT: string;
    /** Local development only: the stand-in user until accounts are ported (see src/auth.ts). */
    DEV_USER_ID?: string;
    /** Secret (`wrangler secret put YOUTUBE_API_KEY`); locally from .dev.vars. Never sent to browsers. */
    YOUTUBE_API_KEY?: string;
    /** Optional cap on YouTube API units per day (default 9000 of the 10,000 allowed). */
    YOUTUBE_DAILY_UNITS?: string;
  }
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
}
interface Env extends Cloudflare.Env {}
