/**
 * Which server this build talks to is fixed at build time by the `__ON_WORKER__` constant (vite.config.ts,
 * from VITE_BACKEND), written directly in each check so the bundler drops the other server's code:
 *   true   the Cloudflare Worker (npm run build:cloud): accounts and storage on the Worker, stats computed in this
 *          browser from the person's history file
 *   false  the local Python app (npm run build): everything from its /api
 */
export type Backend = "worker" | "python";
export const BACKEND: Backend = __ON_WORKER__ ? "worker" : "python";
