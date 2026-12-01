/**
 * Checking a linked Steam library (port of the Python app's Steam fetch): today's library becomes the day's
 * snapshot in the person's history file, and every game that's new or was played since its details were last
 * fetched gets its achievements (the person's unlock times), their rarity and the game's genres. Names, genres and
 * achievement definitions are public facts kept in the shared catalog (app 'steam'); the history keeps only
 * minutes, days and unlock times. A check does a fixed number of Steam calls; what's left is done by the next.
 */
import type { AchievementDef, GameFacts } from "../../../shared/src/games/build";
import { emptyGames, type LibraryGame, needDetails, withSnapshot, withUnlocks } from "../../../shared/src/games/history";
import type { HistoryFile } from "../../../shared/src/records";
import { localWallEpoch } from "../../../shared/src/netflix/build";
import { localDay } from "../../../shared/src/youtube/takeout";
import { getHistory, writeHistory } from "../history";
import { OutOfBudget, SteamApi, SteamError } from "./api";

export interface Link {
  user_id: string;
  account_id: string;
  time_zone: string;
  details: string;
}

export interface SyncResult {
  games: number;
  played: number;
  /** Games whose details are still to be fetched (the next check carries on). */
  pending: number;
  /** Games whose achievements Steam wouldn't show (the profile's "Game details" aren't public). */
  hidden: number;
  error: string | null;
}

/** The next nightly check: 23:40 in the person's time zone, today if that's still ahead, else tomorrow. */
export function nextNightly(now: number, timeZone: string): number {
  const today = localDay(now, timeZone).day;
  const at = localWallEpoch(today, 23 * 3600 + 40 * 60, timeZone);
  if (at > now + 60) return at;
  const tomorrow = localDay(at + 6 * 3600, timeZone).day;
  return localWallEpoch(tomorrow, 23 * 3600 + 40 * 60, timeZone);
}

/** Catalog rows for a game's public facts. */
function saveGame(db: D1Database, appid: string, facts: Partial<GameFacts> & { name: string }, now: number): D1PreparedStatement {
  return db.prepare(`INSERT INTO catalog (app, item_id, kind, status, title, genres, extra, updated_at) VALUES ('steam', ?, 'game', 'ok', ?, ?, '{}', ?)
    ON CONFLICT (app, item_id, kind) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at
    ${facts.genres ? ", genres = excluded.genres" : ""}`).bind(appid, facts.name, JSON.stringify(facts.genres ?? []), now);
}

function saveAchievements(db: D1Database, appid: string, defs: AchievementDef[], now: number): D1PreparedStatement {
  return db.prepare(`INSERT OR REPLACE INTO catalog (app, item_id, kind, status, title, extra, updated_at) VALUES ('steam', ?, 'achievements', 'ok', ?, ?, ?)`)
    .bind(appid, appid, JSON.stringify({ achievements: defs }), now);
}

export async function syncSteam(env: Env, link: Link, now = Date.now() / 1000, budget?: number): Promise<SyncResult> {
  if (!env.STEAM_API_KEY) throw new SteamError("Steam isn't set up on this server.");
  const steam = new SteamApi(env.STEAM_API_KEY, budget);
  const owned = await steam.ownedGames(link.account_id);
  if (!owned) {
    return { games: 0, played: 0, pending: 0, hidden: 0,
      error: "Steam didn't share your library. In Steam: Profile → Edit Profile → Privacy → Game details: Public." };
  }
  const tz = link.time_zone;
  const day = localDay(now, tz).day;
  const library: LibraryGame[] = owned.map((g) => ({ id: String(g.appid), minutes: g.minutes,
    last_played: g.last_played ? localDay(g.last_played, tz).day : null }));
  let history: HistoryFile = withSnapshot((await getHistory(env.FILES, link.user_id, "steam")) ?? emptyGames("steam"), day, library);
  const writes: D1PreparedStatement[] = owned.map((g) => saveGame(env.DB, String(g.appid), { name: g.name }, now));

  const details = JSON.parse(link.details || "{}") as Record<string, number>;
  const todo = needDetails(library, details);
  let hidden = 0;
  let done = 0;
  for (const g of todo) {
    try {
      const appid = Number(g.id);
      const ach = await steam.achievements(link.account_id, appid);
      if (ach.private) {   // hidden: not marked as fetched, so the next check asks again
        hidden += 1;
        done += 1;
        continue;
      }
      const rarity = ach.list.length ? await steam.rarity(appid) : {};
      const known = await env.DB.prepare("SELECT genres FROM catalog WHERE app = 'steam' AND kind = 'game' AND item_id = ? AND genres != '[]'")
        .bind(g.id).first<{ genres: string }>();
      const genres = known ? undefined : await steam.genres(appid);
      history = withUnlocks(history, g.id, ach.list.filter((a) => a.unlocked).map((a) => ({ api: a.api, unlocked_at: a.unlocked! })));
      writes.push(saveAchievements(env.DB, g.id, ach.list.map((a) => ({ api: a.api, name: a.name, desc: a.desc, rarity: rarity[a.api] ?? null })), now));
      if (genres) writes.push(saveGame(env.DB, g.id, { name: owned.find((o) => String(o.appid) === g.id)!.name, genres }, now));
      details[g.id] = g.minutes;
      done += 1;
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      throw e;
    }
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50));
  await writeHistory(env.FILES, link.user_id, history);
  const pending = todo.length - done;
  await env.DB.batch([
    env.DB.prepare("UPDATE game_links SET synced_at = ?, next_sync = ?, details = ?, last_error = ? WHERE user_id = ? AND app = 'steam'")
      .bind(now, pending ? now : nextNightly(now, tz), JSON.stringify(details), hidden ? "hidden_achievements" : null, link.user_id),
    env.DB.prepare("INSERT INTO imports (user_id, app, imported_at, rows, route, file_sha256) VALUES (?, 'steam', ?, ?, 'sign_in', NULL)")
      .bind(link.user_id, now, history.games.length + history.snapshots.length + history.achievements.length),
  ]);
  return { games: owned.length, played: library.filter((g) => g.minutes > 0).length, pending, hidden, error: null };
}

/** The nightly checks that are due (wrangler.toml [triggers], hourly), a bounded number per run. */
export async function nightlySteam(env: Env, now = Date.now() / 1000, max = 25): Promise<number> {
  if (!env.STEAM_API_KEY) return 0;
  const { results } = await env.DB.prepare("SELECT user_id, account_id, time_zone, details FROM game_links WHERE app = 'steam' AND next_sync <= ? ORDER BY next_sync LIMIT ?")
    .bind(now, max).all<Link>();
  let n = 0;
  for (const link of results) {
    try {
      await syncSteam(env, link, now);
      n += 1;
    } catch (e) {
      // try again next hour; the reason is generic (never a response body)
      await env.DB.prepare("UPDATE game_links SET next_sync = ?, last_error = ? WHERE user_id = ? AND app = 'steam'")
        .bind(now + 3600, e instanceof SteamError ? e.message.slice(0, 200) : "check_failed", link.user_id).run();
    }
  }
  return n;
}
