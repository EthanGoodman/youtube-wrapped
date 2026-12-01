/**
 * Keeping a games history file up to date from the platform's answers: each check's library becomes that day's
 * snapshot (a day's last check stands), the lifetime totals are updated, and each game's unlocks replaced when its
 * details are fetched again. Only minutes, dates and unlock times are kept; names and pictures are public catalog
 * facts. Snapshot rows are kept only for games with playtime (an unplayed game adds nothing to any delta).
 */
import { type Achievement, type Game, type GameApp, type GameSnapshot, type HistoryFile, SCHEMA_VERSION } from "../records";
import { cmpStr } from "../stats/py";

/** One game in a library check, as the platform says it. */
export interface LibraryGame {
  id: string;
  minutes: number;
  /** Local days (the person's time zone). */
  last_played: string | null;
  acquired?: string | null;
  first_played?: string | null;
  plays?: number | null;
}

export const emptyGames = (app: GameApp): HistoryFile =>
  ({ schema: SCHEMA_VERSION, app, plays: [], games: [], snapshots: [], achievements: [], events: [], labels: {}, prime_choice: null });

const later = (a: string | null | undefined, b: string | null | undefined) => (!a ? b ?? null : !b ? a : cmpStr(a, b) >= 0 ? a : b);
const earlier = (a: string | null | undefined, b: string | null | undefined) => (!a ? b ?? null : !b ? a : cmpStr(a, b) <= 0 ? a : b);

/** `history` with `library` as the snapshot for `day` (replacing an earlier check that day) and the totals updated. */
export function withSnapshot(history: HistoryFile, day: string, library: LibraryGame[]): HistoryFile {
  const app = history.app as GameApp;
  const snapshots: GameSnapshot[] = [...history.snapshots.filter((s) => s.day !== day),
    ...library.filter((g) => g.minutes > 0).map((g) => ({ app, game_id: g.id, day, minutes: g.minutes }))];
  snapshots.sort((a, b) => cmpStr(a.day, b.day) || cmpStr(a.game_id, b.game_id));
  const games = new Map(history.games.map((g) => [g.game_id, g]));
  const latestDay = history.snapshots.reduce((d, s) => (cmpStr(s.day, d) > 0 ? s.day : d), "");
  const isLatest = cmpStr(day, latestDay) >= 0;
  for (const g of library) {
    const old = games.get(g.id);
    const next: Game = {
      app, game_id: g.id,
      minutes_total: isLatest || !old ? g.minutes : old.minutes_total,
      last_played_date: later(old?.last_played_date, g.last_played),
      acquired_date: (isLatest ? g.acquired ?? old?.acquired_date : old?.acquired_date ?? g.acquired) ?? null,
      first_played_date: earlier(old?.first_played_date, g.first_played),
      plays: (isLatest ? g.plays ?? old?.plays : old?.plays ?? g.plays) ?? null,
    };
    games.set(g.id, next);
  }
  return { ...history, snapshots, games: [...games.values()] };
}

/** `history` with one game's unlocks replaced (its details were fetched again). */
export function withUnlocks(history: HistoryFile, gameId: string, unlocks: { api: string; unlocked_at: number; kind?: Achievement["kind"] }[]): HistoryFile {
  const app = history.app as GameApp;
  return { ...history, achievements: [...history.achievements.filter((a) => a.game_id !== gameId),
    ...unlocks.map((u) => ({ app, game_id: gameId, achievement_id: u.api, unlocked_at: u.unlocked_at, ...(u.kind ? { kind: u.kind } : {}) }))] };
}

/** Games whose details should be fetched: new, or played since their details were last saved (most played first). */
export function needDetails(library: LibraryGame[], fetchedAt: Record<string, number>): LibraryGame[] {
  return library.filter((g) => g.minutes > 0 && fetchedAt[g.id] !== g.minutes)
    .sort((a, b) => b.minutes - a.minutes || cmpStr(a.id, b.id));
}
