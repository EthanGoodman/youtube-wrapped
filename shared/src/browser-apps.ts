/**
 * Apps whose stats are computed in the person's browser from their stored history file (the Cloudflare
 * version). The rest still run on the Python app until they're ported.
 */
export const BROWSER_APPS: readonly string[] = ["youtube", "netflix", "prime_video", "spotify", "steam"];

/** Capabilities that don't exist in the hosted version (search history is never stored). */
export const DROPPED_CAPABILITIES: readonly string[] = ["search"];
