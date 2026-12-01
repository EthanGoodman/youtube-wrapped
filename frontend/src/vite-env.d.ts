/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "worker" in the Cloudflare build (npm run build:cloud); otherwise the page talks to the Python app. */
  readonly VITE_BACKEND?: string;
}

/** Set by vite.config.ts from VITE_BACKEND: true in the Cloudflare build. */
declare const __ON_WORKER__: boolean;
