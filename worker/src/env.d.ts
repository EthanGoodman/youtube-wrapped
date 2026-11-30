declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FILES: R2Bucket;
    ASSETS: Fetcher;
  }
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
}
interface Env extends Cloudflare.Env {}
