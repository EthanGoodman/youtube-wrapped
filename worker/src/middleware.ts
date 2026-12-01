/** Middleware every /api route runs through. */
import type { MiddlewareHandler } from "hono";
import type { z } from "zod";
import type { Context } from "hono";
import { checkCsrf, currentSession } from "./accounts/session";
import { ApiError, badRequest, forbidden, unauthorized } from "./errors";
import type { AppEnv } from "./types";

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cross-site request protection (OWASP CSRF cheat sheet: "Fetch Metadata" and "Verifying Origin"; web.dev's
 * resource isolation policy). Browsers label each request with where it came from:
 *  - a write must come from this site itself (a cross-site or sibling-subdomain origin is refused);
 *  - a read from another site is refused too, unless it's a top-level navigation (a link, or Google
 *    sending someone back after sign-in), since no other site has a reason to load this API.
 * Requests without these headers aren't from a browser page (scripts, curl) and carry no one's cookies,
 * so there's nothing to forge.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const site = c.req.header("sec-fetch-site");
  const origin = c.req.header("origin");
  const refuse = () => {
    throw forbidden("cross_site", "This request came from another site.");
  };
  if (UNSAFE.has(c.req.method)) {
    if (site && site !== "same-origin" && site !== "none") refuse();
    if (origin && origin !== new URL(c.req.url).origin) refuse();
  } else if (site === "cross-site") {
    const navigation = c.req.header("sec-fetch-mode") === "navigate" && c.req.header("sec-fetch-dest") === "document";
    if (!navigation) refuse();
  }
  await next();
};

/** API answers are personal: never cached by the browser or anything in between. */
export const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
};

/** Routes that need someone signed in (sets c.var.userId); their writes also need the CSRF token. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const found = await currentSession(c);
  if (!found) throw unauthorized();
  if (UNSAFE.has(c.req.method)) checkCsrf(c);
  c.set("userId", found.user.id);
  await next();
};

/** A JSON body checked against a schema, or a 400/415 that says what's wrong. */
export async function jsonBody<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  if (!(c.req.header("content-type") ?? "").startsWith("application/json")) {
    throw new ApiError(415, "send_json", "Send JSON (content-type: application/json).");
  }
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest("not_json", "The body isn't valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw badRequest("invalid", "Some of what was sent isn't valid.");
  return parsed.data;
}
