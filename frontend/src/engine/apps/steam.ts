/**
 * Steam in the browser: the server keeps the history (it checks the linked library each night and when asked);
 * here the stats are built from it with the games' public facts from the shared catalog.
 */
import PERSONALITIES from "../../../../shared/src/generated/personalities-steam.json";
import { buildGames, type GamesCatalog } from "../../../../shared/src/games/build";
import { GAME_LINKS } from "../../../../shared/src/games/links";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import { ApiError, sendJson } from "../../data/http";
import { num } from "../util";
import type { EngineApp } from "./types";

const BATCH = 500;
const MAX_ROUNDS = 40;

interface SyncAnswer { games: number; played: number; pending: number; hidden: number; error: string | null }

async function catalogFor(ids: string[]): Promise<GamesCatalog> {
  const out: GamesCatalog = { games: {}, achievements: {} };
  for (let i = 0; i < ids.length; i += BATCH) {
    const part = await sendJson<GamesCatalog>("POST", "/api/catalog/games", { app: "steam", ids: ids.slice(i, i + BATCH) });
    Object.assign(out.games, part.games);
    Object.assign(out.achievements, part.achievements);
  }
  return out;
}

export const steam: EngineApp = {
  personalities: PERSONALITIES as Personalities,

  async build(SQL, history, { timeZone, onStep }) {
    const ids = [...new Set([...history.games.map((g) => g.game_id), ...history.achievements.map((a) => a.game_id)])];
    onStep(`Looking up ${num(ids.length)} games`);
    const catalog = await catalogFor(ids);
    onStep("Working out your stats");
    const db = buildGames(SQL, history, catalog, { timeZone, links: GAME_LINKS.steam });
    // the history changes with every check (a new snapshot), which rebuilds anyway
    return { db, validUntil: Date.now() + 30 * 86_400_000 };
  },

  async sync({ timeZone, step }) {
    step("Checking your Steam library");
    for (let round = 1; ; round++) {
      const r = await sendJson<SyncAnswer>("POST", `/api/steam/sync?tz=${encodeURIComponent(timeZone)}`, {});
      if (r.error) throw new ApiError(409, r.error, "steam_private");
      if (round === 1) step(`${num(r.games)} games, ${num(r.played)} played`);
      if (r.hidden) step(`Steam hid the achievements of ${num(r.hidden)} games: set Profile → Edit Profile → Privacy → Game details to Public`);
      if (!r.pending) return;
      if (round >= MAX_ROUNDS) {
        step(`${num(r.pending)} games' details are still to come; the next check carries on`);
        return;
      }
      step(`Achievements: ${num(r.pending)} games to go`);
    }
  },
};
