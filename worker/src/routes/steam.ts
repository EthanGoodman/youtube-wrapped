/**
 * Steam, linked to the signed-in account through Steam's own sign-in (OpenID 2.0): nobody pastes an API key or a
 * profile link. A one-time state cookie ties Steam's answer to the browser that asked, and the answer is checked
 * with Steam itself before the SteamID is kept.
 *   GET    /api/steam/login?tz=<IANA zone>   to Steam's sign-in page
 *   GET    /api/steam/callback               Steam sends the browser back here
 *   GET    /api/steam/status                 linked or not, when it was last checked, why a check failed
 *   POST   /api/steam/sync                   check the library now (the browser repeats it while `pending`)
 *   DELETE /api/steam/link                   unlink (the history stays until deleted on Add an app)
 */
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { newToken, sameString } from "../accounts/crypto";
import { cookieNames } from "../accounts/session";
import { ApiError } from "../errors";
import { requireUser } from "../middleware";
import { STEAM_OP, SteamError, verifySignIn } from "../steam/api";
import { nextNightly, syncSteam } from "../steam/sync";
import type { AppEnv } from "../types";

const STATE_TTL_S = 600;

/** An IANA time zone this runtime knows ("America/New_York"), else UTC. */
export function timeZoneOr(tz: string | undefined): string {
  if (!tz || tz.length > 64 || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

const back = (result: string) => `/sources?add=steam&steam=${result}`;

export const steam = new Hono<AppEnv>()
  .use(requireUser)
  .get("/login", async (c) => {
    if (!c.env.STEAM_API_KEY) throw new ApiError(404, "steam_off", "Steam isn't set up on this server.");
    const site = new URL(c.env.SITE_URL);
    const state = newToken();
    const tz = timeZoneOr(c.req.query("tz"));
    const params = new URLSearchParams({
      "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "checkid_setup",
      "openid.return_to": `${site.origin}/api/steam/callback?state=${state}`, "openid.realm": site.origin,
      "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
      "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
    });
    setCookie(c, cookieNames(c).steam, `${state}.${tz}`, { path: "/api/steam", maxAge: STATE_TTL_S, httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax" });
    return c.redirect(`${STEAM_OP}?${params}`, 303);
  })
  .get("/callback", async (c) => {
    const cookie = getCookie(c, cookieNames(c).steam) ?? "";
    deleteCookie(c, cookieNames(c).steam, { path: "/api/steam", secure: new URL(c.req.url).protocol === "https:" });
    const [expected = "", tz = "UTC"] = cookie.split(".");
    const q = c.req.query();
    const state = q.state ?? "";
    if (!state || !expected || state.length > 100 || !sameString(state, expected)) return c.redirect(back("expired"), 303);
    if (q["openid.mode"] === "cancel") return c.redirect(back("cancelled"), 303);
    const steamId = await verifySignIn(q, `${new URL(c.env.SITE_URL).origin}/api/steam/callback?state=${state}`);
    if (!steamId) return c.redirect(back("failed"), 303);
    const taken = await c.env.DB.prepare("SELECT 1 FROM game_links WHERE app = 'steam' AND account_id = ? AND user_id != ?")
      .bind(steamId, c.var.userId).first();
    if (taken) return c.redirect(back("taken"), 303);
    const now = Date.now() / 1000;
    await c.env.DB.prepare(`INSERT INTO game_links (user_id, app, account_id, time_zone, linked_at, next_sync) VALUES (?, 'steam', ?, ?, ?, ?)
      ON CONFLICT (user_id, app) DO UPDATE SET account_id = excluded.account_id, time_zone = excluded.time_zone,
        linked_at = excluded.linked_at, next_sync = excluded.next_sync, details = CASE WHEN game_links.account_id = excluded.account_id
        THEN game_links.details ELSE '{}' END, last_error = NULL`)
      .bind(c.var.userId, steamId, timeZoneOr(tz), now, nextNightly(now, timeZoneOr(tz))).run();
    return c.redirect(back("ok"), 303);
  })
  .get("/status", async (c) => {
    const link = await c.env.DB.prepare("SELECT synced_at, last_error FROM game_links WHERE user_id = ? AND app = 'steam'")
      .bind(c.var.userId).first<{ synced_at: number | null; last_error: string | null }>();
    return c.json({ available: Boolean(c.env.STEAM_API_KEY), linked: Boolean(link), synced_at: link?.synced_at ?? null,
      hidden_achievements: link?.last_error === "hidden_achievements", error: link?.last_error && link.last_error !== "hidden_achievements" ? link.last_error : null });
  })
  .post("/sync", async (c) => {
    const link = await c.env.DB.prepare("SELECT user_id, account_id, time_zone, details FROM game_links WHERE user_id = ? AND app = 'steam'")
      .bind(c.var.userId).first<{ user_id: string; account_id: string; time_zone: string; details: string }>();
    if (!link) throw new ApiError(409, "steam_not_linked", "Sign in through Steam first.");
    // the browser's own zone, so a check from a new place dates play there (kept for the nightly check too)
    const tz = c.req.query("tz") ? timeZoneOr(c.req.query("tz")) : link.time_zone;
    if (tz !== link.time_zone) {
      await c.env.DB.prepare("UPDATE game_links SET time_zone = ? WHERE user_id = ? AND app = 'steam'").bind(tz, c.var.userId).run();
    }
    try {
      return c.json(await syncSteam(c.env, { ...link, time_zone: tz }));
    } catch (e) {
      if (e instanceof SteamError) throw new ApiError(502, "steam_error", e.message);
      throw e;
    }
  })
  .delete("/link", async (c) => {
    await c.env.DB.prepare("DELETE FROM game_links WHERE user_id = ? AND app = 'steam'").bind(c.var.userId).run();
    return c.json({ ok: true });
  });
