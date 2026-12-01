declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FILES: R2Bucket;
    ASSETS: Fetcher;
    /** Rate-limit counters for sign-in and account actions (accounts/limits.ts). */
    LIMITER: DurableObjectNamespace<import("./accounts/limits").RateLimiter>;
    /** Cloudflare Email Service: account emails. */
    EMAIL: SendEmail;
    /** "production" unless `npm run dev` says "development". */
    ENVIRONMENT: string;
    /** Where links in emails point, e.g. https://mymediashelf.example (never taken from the request). */
    SITE_URL: string;
    /** The address account emails come from, on a domain set up in Cloudflare Email Service. */
    MAIL_FROM: string;
    /** Secret: 32 random bytes, base64url. Encrypts 2FA secrets and keys recovery-code hashes. */
    ACCOUNTS_KEY: string;
    /** Secrets for "Continue with Google" (optional: the button hides without them). */
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    /** Secret: Steam Web API key, for linked Steam libraries. Never sent to browsers. */
    STEAM_API_KEY?: string;
    /** Secret: Last.fm API key, for music genres. */
    LASTFM_API_KEY?: string;
    /** Secret: TMDB API Read Access Token, for show and movie lookups. */
    TMDB_TOKEN?: string;
    /** Secret: the YouTube Data API key for title lookups. Never sent to browsers. */
    YOUTUBE_API_KEY?: string;
    /** Optional cap on YouTube API units per day (default 9000 of the 10,000 allowed). */
    YOUTUBE_DAILY_UNITS?: string;
  }
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
}
interface Env extends Cloudflare.Env {}
