/**
 * "Continue with Google": OpenID Connect, authorization code + PKCE (port of the Python app's accounts/google.py).
 *
 * The person signs in on Google's own page; we never see their Google password. Each attempt has a random
 * single-use `state`, a `nonce` bound into the ID token, and a PKCE verifier. They travel in an encrypted,
 * HttpOnly cookie that lives 10 minutes (Workers keep no memory between requests), so Google's answer is only
 * accepted in the browser that started the sign-in: no login CSRF. The ID token comes straight from Google's
 * token endpoint over TLS, so per OpenID Connect Core 3.1.3.7 its claims are checked (issuer, audience,
 * expiry, nonce, verified email) without a separate signature step.
 */
import { b64url, fromB64url, Keys, newToken, sameString } from "./crypto";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
export const STATE_TTL_S = 600;
const CONTEXT = "google-sign-in";

export class GoogleError extends Error {}

export interface Pending {
  state: string;
  nonce: string;
  verifier: string;
  expires: number;
  linkUser: string | null;       // set when a signed-in person is connecting Google to their account
}

export interface Identity {
  sub: string;                   // Google's stable id for the person
  email: string;
}

export const configured = (env: Env): boolean => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export const redirectUri = (env: Env): string => `${env.SITE_URL.replace(/\/+$/, "")}/api/account/google/callback`;

async function s256(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** The Google URL to send the browser to, and the sealed cookie value that remembers this attempt. */
export async function start(env: Env, keys: Keys, linkUser: string | null): Promise<{ url: string; cookie: string }> {
  if (!configured(env)) throw new GoogleError("Google sign-in isn't set up on this server.");
  const pending: Pending = { state: newToken(), nonce: newToken(), verifier: newToken() + newToken(),
    expires: Date.now() / 1000 + STATE_TTL_S, linkUser };
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: redirectUri(env), response_type: "code",
    scope: "openid email profile", state: pending.state, nonce: pending.nonce,
    code_challenge: await s256(pending.verifier), code_challenge_method: "S256", prompt: "select_account",
  });
  return { url: `${AUTH_URL}?${query}`, cookie: b64url(await keys.seal(JSON.stringify(pending), CONTEXT)) };
}

async function readCookie(keys: Keys, cookie: string | undefined): Promise<Pending | null> {
  if (!cookie || cookie.length > 2000) return null;
  try {
    return JSON.parse(await keys.open(fromB64url(cookie), CONTEXT)) as Pending;
  } catch {
    return null;   // tampered with, or sealed with another key
  }
}

function claims(idToken: unknown): Record<string, unknown> {
  try {
    const payload = String(idToken).split(".")[1]!;
    return JSON.parse(new TextDecoder().decode(fromB64url(payload))) as Record<string, unknown>;
  } catch {
    throw new GoogleError("Google sent an unreadable answer. Try again.");
  }
}

/** Check Google's answer; returns the person and the account they were linking to (if any). */
export async function finish(env: Env, keys: Keys, code: string | undefined, state: string | undefined, cookie: string | undefined,
  fetcher: typeof fetch = fetch): Promise<{ identity: Identity; linkUser: string | null }> {
  const pending = await readCookie(keys, cookie);
  if (!state || !pending || !sameString(state, pending.state)) throw new GoogleError("That sign-in link didn't come from this browser. Try again.");
  if (pending.expires < Date.now() / 1000) throw new GoogleError("That sign-in expired. Try again.");
  if (!code) throw new GoogleError("Google sign-in was cancelled.");

  let tokens: Record<string, unknown>;
  try {
    const res = await fetcher(TOKEN_URL, {
      method: "POST", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: redirectUri(env), grant_type: "authorization_code", code_verifier: pending.verifier }),
    });
    if (!res.ok) throw new GoogleError("Google refused the sign-in. Try again.");
    tokens = await res.json() as Record<string, unknown>;
  } catch (e) {
    if (e instanceof GoogleError) throw e;
    throw new GoogleError("Couldn't reach Google. Try again.");
  }
  const c = claims(tokens.id_token);
  if (!ISSUERS.has(String(c.iss)) || c.aud !== env.GOOGLE_CLIENT_ID) throw new GoogleError("Google's answer wasn't meant for this site.");
  if (Number(c.exp ?? 0) < Date.now() / 1000 - 60) throw new GoogleError("Google's answer expired. Try again.");
  if (!c.nonce || !sameString(String(c.nonce), pending.nonce)) throw new GoogleError("Google's answer didn't match this sign-in. Try again.");
  if ((c.email_verified !== true && c.email_verified !== "true") || !c.email || !c.sub) {
    throw new GoogleError("Your Google account's email isn't verified, so it can't be used here.");
  }
  return { identity: { sub: String(c.sub), email: String(c.email).trim().toLowerCase() }, linkUser: pending.linkUser };
}
