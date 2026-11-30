declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FILES: R2Bucket;
    ASSETS: Fetcher;
    /** "production" unless `npm run dev` says "development". */
    ENVIRONMENT: string;
    /** Local development only: the stand-in user until accounts are ported (see src/auth.ts). */
    DEV_USER_ID?: string;
  }
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
}
interface Env extends Cloudflare.Env {}
