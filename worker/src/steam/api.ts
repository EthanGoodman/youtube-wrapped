/**
 * Steam's official Web API with the site's own key (STEAM_API_KEY, never sent to browsers), and Steam's OpenID
 * sign-in check (port of the Python app's connectors/steam/api.py and steam_signin.py). The profile's "Game
 * details" must be public for the library and achievements; genres come from the store's public app details.
 */
import { pyRound } from "../../../shared/src/stats/py";

export const API = "https://api.steampowered.com/";
export const STORE = "https://store.steampowered.com/api/appdetails";
export const STEAM_OP = "https://steamcommunity.com/openid/login";
export const STEAM_ID = /^7656\d{13}$/;
const CLAIMED = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;

export class SteamError extends Error {}
/** This request's share of Steam calls is spent: carry on in the next one. */
export class OutOfBudget extends Error {}

type Json = Record<string, any>;

export class SteamApi {
  left: number;

  constructor(private readonly key: string, budget = 150) {
    this.left = budget;
  }

  /** GET a Web API or store URL (the key only ever goes to the Web API). `null` when the profile hides it. */
  private async get(url: string, params: Record<string, string | number>): Promise<Json | null> {
    for (let attempt = 1; ; attempt++) {
      if (this.left <= 0) throw new OutOfBudget();
      this.left--;
      const u = new URL(url);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
      if (url.startsWith(API)) u.searchParams.set("key", this.key);
      let res: Response;
      try {
        res = await fetch(u, { headers: { accept: "application/json" } });
      } catch {
        if (attempt < 3) continue;
        throw new SteamError("Couldn't reach Steam.");
      }
      const body = (await res.json().catch(() => ({}))) as Json;
      if (res.status === 403 && JSON.stringify(body).toLowerCase().includes("not public")) return null;
      if ((res.status === 401 || res.status === 403) && url.startsWith(API)) throw new SteamError("Steam rejected the site's API key.");
      if ((res.status === 429 || res.status >= 502) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      if (res.status === 429) throw new OutOfBudget();   // try again in a later request
      if ([400, 404, 500].includes(res.status)) return {};   // e.g. a game without stats answers 400
      if (!res.ok) throw new SteamError(`Steam answered ${res.status}.`);
      return body;
    }
  }

  /** The library: lifetime minutes and last played (epoch) per game. Null when "Game details" isn't public. */
  async ownedGames(steamId: string): Promise<{ appid: number; name: string; minutes: number; last_played: number | null }[] | null> {
    const r = (await this.get(`${API}IPlayerService/GetOwnedGames/v1/`, { steamid: steamId, include_appinfo: 1, include_played_free_games: 1 }))?.response;
    if (!r || !Array.isArray(r.games)) return null;
    return r.games.filter((g: Json) => g && Number.isInteger(g.appid)).map((g: Json) => ({
      appid: g.appid as number, name: String(g.name || `App ${g.appid}`).slice(0, 300), minutes: Math.max(0, Math.trunc(Number(g.playtime_forever) || 0)),
      last_played: Math.trunc(Number(g.rtime_last_played) || 0) || null,
    }));
  }

  /** One game's achievements with the person's unlock times; `private` when the profile hides them. */
  async achievements(steamId: string, appid: number): Promise<{ private: boolean; list: { api: string; name: string | null; desc: string | null; unlocked: number | null }[] }> {
    const ps = await this.get(`${API}ISteamUserStats/GetPlayerAchievements/v1/`, { steamid: steamId, appid, l: "english" });
    if (ps === null) return { private: true, list: [] };
    const list = ((ps.playerstats ?? {}).achievements ?? []) as Json[];
    return { private: false, list: list.filter((a) => a && typeof a.apiname === "string").map((a) => ({
      api: String(a.apiname).slice(0, 200), name: typeof a.name === "string" ? a.name.slice(0, 500) : null,
      desc: typeof a.description === "string" ? a.description.slice(0, 500) : null,
      unlocked: a.achieved && a.unlocktime ? Math.trunc(Number(a.unlocktime)) : null,
    })) };
  }

  /** How many players have each achievement (%), by api name. */
  async rarity(appid: number): Promise<Record<string, number>> {
    const r = await this.get(`${API}ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/`, { gameid: appid });
    const out: Record<string, number> = {};
    for (const a of ((r?.achievementpercentages ?? {}).achievements ?? []) as Json[]) {
      const pct = Number(a?.percent);
      if (a && typeof a.name === "string" && Number.isFinite(pct)) out[a.name] = pyRound(pct, 2);   // as Python rounds
    }
    return out;
  }

  /** A game's store genres (public, no key). */
  async genres(appid: number): Promise<string[]> {
    const r = await this.get(STORE, { appids: appid, filters: "genres" });
    const data = ((r ?? {})[String(appid)] ?? {}).data ?? {};
    return ((data.genres ?? []) as Json[]).map((g) => g?.description).filter((d): d is string => typeof d === "string").slice(0, 6);
  }
}

/**
 * Steam's sign-in answer → the SteamID, after checking it really came from Steam (OpenID check_authentication) and
 * was meant for this site's callback. Null when anything doesn't hold.
 */
export async function verifySignIn(q: Record<string, string>, returnTo: string): Promise<string | null> {
  const claimed = CLAIMED.exec(q["openid.claimed_id"] ?? "");
  if (q["openid.mode"] !== "id_res" || q["openid.op_endpoint"] !== STEAM_OP || !claimed
    || q["openid.identity"] !== q["openid.claimed_id"] || q["openid.return_to"] !== returnTo) return null;
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (k.startsWith("openid.")) form.set(k, v);
  form.set("openid.mode", "check_authentication");
  try {
    const res = await fetch(STEAM_OP, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
    const text = await res.text();
    return res.ok && text.split("\n").some((l) => l.trim() === "is_valid:true") && STEAM_ID.test(claimed[1]!) ? claimed[1]! : null;
  } catch {
    return null;
  }
}
