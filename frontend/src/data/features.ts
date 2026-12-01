/**
 * What the server this build talks to offers, so the page never shows (or calls) something that isn't there.
 * The Worker gains each of these as it's ported from the Python app.
 */

/** Friends, Explore, public profiles, privacy and block settings, and the shelf's hidden apps saved on the account. */
export const HAS_SOCIAL: boolean = !__ON_WORKER__;
