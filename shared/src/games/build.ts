/**
 * The games family's stats tables, in memory (port of the Python app's connectors/games.py build): what's really
 * known about your play, and nothing invented. Game platforms give running totals per game, not sessions, so
 *   - hours are dated only where they can be: the growth between a day's snapshot and the previous day's is play on
 *     that day (the server checks each person's library near their midnight);
 *   - everything else (hours from before tracking began, growth across a gap of days) has no date: it counts in
 *     lifetime totals only (the undated_watches table) and never reaches a calendar, chart, record or Wrapped;
 *   - the past is told by achievements instead: each unlock is a real, timestamped moment of play.
 */
import type { SqlJsStatic } from "sql.js";
import type { HistoryFile } from "../records";
import { Db, type Params } from "../stats/db";
import { UNDATED_TABLE } from "../stats/common";
import { cmpStr, dayNumber, localIso } from "../stats/py";
import { GENERIC_INDEXES, GENERIC_SCHEMA, LOOKUP_INDEXES } from "../stats/schema";
import { localWallEpoch } from "../netflix/build";
import { localDay } from "../youtube/takeout";

/** Public facts about one game (the shared catalog). */
export interface GameFacts {
  name: string;
  genres: string[];
  /** Where the platform's art and store page are, when not at a fixed address. */
  poster?: string | null;
  header?: string | null;
  url?: string | null;
}

/** One achievement or trophy as the game defines it, with how rare it is. */
export interface AchievementDef {
  api: string;
  name: string | null;
  desc: string | null;
  /** % of players who have it. */
  rarity: number | null;
  kind?: "platinum" | "gold" | "silver" | "bronze" | null;
}

export interface GamesCatalog {
  games: Record<string, GameFacts>;
  /** Every achievement of each game, by game id. */
  achievements: Record<string, AchievementDef[]>;
}

/** A game id → its poster, header and store page when the catalog doesn't name them (the platform's fixed addresses). */
export type Links = (gameId: string) => [poster: string | null, header: string | null, url: string | null];

export interface GamesBuildOptions {
  timeZone: string;
  links: Links;
  builtAt?: string;
}

/**
 * Daily totals {day: {game: minutes}} → the growth since the previous snapshot, dated only when that snapshot is
 * from the day before. The first snapshot is the baseline; a total that goes down (refunds) counts as no play.
 */
export function snapshotDeltas(snaps: Map<string, Map<string, number>>): [day: string, game: string, minutes: number, dated: boolean][] {
  const out: [string, string, number, boolean][] = [];
  let prevDay: string | null = null;
  let prev = new Map<string, number>();
  for (const day of [...snaps.keys()].sort()) {
    const cur = snaps.get(day)!;
    if (prevDay !== null) {
      for (const game of [...cur.keys()].sort(cmpStr)) {
        const grew = cur.get(game)! - (prev.get(game) ?? 0);
        if (grew > 0) out.push([day, game, grew, dayNumber(day) - dayNumber(prevDay) === 1]);
      }
    }
    prevDay = day;
    prev = cur;
  }
  return out;
}

const WATCH_COLS = ["entry_id", "kind", "video_id", "channel_id", "start_epoch", "local_iso", "local_date", "year", "month", "local_hour",
  "local_minute", "local_dow", "duration_s", "est_s", "max_s", "est_method", "gap_next_s", "session_id", "bucket", "short_basis",
  "is_background", "is_live", "delayed_fix", "category_id", "published_epoch"];
const ITEM_COLS = ["item_id", "status", "title", "creator_id", "thumb_small", "thumb_large", "duration_s", "published_at", "category_id", "url", "extra", "album_id"];
const CREATOR_COLS = ["creator_id", "status", "title", "handle", "avatar_url", "subscriber_count", "item_count", "country", "created_at", "url", "extra"];

export const GAME_ACHIEVEMENTS_SCHEMA = `
CREATE TABLE game_achievements (
    game        TEXT NOT NULL,
    api         TEXT NOT NULL,
    name        TEXT,
    description TEXT,
    unlocked    INTEGER,
    rarity      REAL,
    kind        TEXT,
    PRIMARY KEY (game, api)
);`;

/** Python's json.dumps for the item extras (", " and ": " separators, null as null). */
const pyJson = (o: Record<string, unknown>) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v ?? null)}`).join(", ")}}`;

export function buildGames(SQL: SqlJsStatic, history: HistoryFile, catalog: GamesCatalog, opts: GamesBuildOptions): Db {
  const tz = opts.timeZone;
  const snaps = new Map<string, Map<string, number>>();
  for (const s of history.snapshots) {
    if (!snaps.has(s.day)) snaps.set(s.day, new Map());
    snaps.get(s.day)!.set(s.game_id, s.minutes);
  }
  const db = new Db(new SQL.Database());
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;");
  db.exec(GENERIC_SCHEMA + GAME_ACHIEVEMENTS_SCHEMA);
  db.exec("BEGIN");

  // every achievement of each game the catalog knows, with the person's unlocks; unknown games: just their unlocks
  const unlocked = new Map<string, number>();
  for (const a of history.achievements) unlocked.set(`${a.game_id}\u0000${a.achievement_id}`, a.unlocked_at);
  const achRows: Params[] = [];
  const kinds = new Map<string, string | null>();
  for (const a of history.achievements) if (a.kind) kinds.set(`${a.game_id}\u0000${a.achievement_id}`, a.kind);
  const defined = new Set<string>();
  for (const [game, defs] of Object.entries(catalog.achievements)) {
    for (const d of defs) {
      const k = `${game}\u0000${d.api}`;
      defined.add(k);
      achRows.push([game, d.api, d.name, d.desc, unlocked.get(k) ?? null, d.rarity, d.kind ?? kinds.get(k) ?? null]);
    }
  }
  for (const a of history.achievements) {
    const k = `${a.game_id}\u0000${a.achievement_id}`;
    if (!defined.has(k)) achRows.push([a.game_id, a.achievement_id, null, null, a.unlocked_at, null, a.kind ?? null]);
  }
  db.insertRows("game_achievements", ["game", "api", "name", "description", "unlocked", "rarity", "kind"], achRows);

  if (!snaps.size) {
    db.exec("COMMIT");
    db.setMeta("built_at", opts.builtAt ?? new Date().toISOString());
    return db;
  }
  const days = [...snaps.keys()].sort();
  const first = days[0]!;
  const latest = days[days.length - 1]!;

  const plays: [day: string, game: string, minutes: number, how: string][] = [];
  const undated = new Map<string, number>();
  for (const [game, minutes] of snaps.get(first)!) if (minutes > 0) undated.set(game, (undated.get(game) ?? 0) + minutes);
  for (const [day, game, minutes, dated] of snapshotDeltas(snaps)) {
    if (dated) plays.push([day, game, minutes, "snapshot"]);
    else undated.set(game, (undated.get(game) ?? 0) + minutes);
  }
  // undated minutes ride on the first snapshot day (inside every all-time range) in their own table
  for (const game of [...undated.keys()].sort(cmpStr)) plays.push([first, game, undated.get(game)!, "undated"]);
  plays.sort((a, b) => cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]) || a[2] - b[2] || cmpStr(a[3], b[3]));

  const watches: Params[] = plays.map(([day, game, minutes, how], i) => {
    // the time of day isn't known (a snapshot says how much, not when): local noon
    const start = localWallEpoch(day, 12 * 3600, tz);
    const iso = localIso(start, localDay(start, tz).offsetMin);
    const n = i + 1;
    return [n, "play", `game:${game}`, `game:${game}`, start, iso, day, +day.slice(0, 4), day.slice(0, 7), 12, 720,
      (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, minutes * 60, minutes * 60, null, how, null, n, "long", null, 0, 0, 0, null, null];
  });

  // days with real activity: tracked play, unlocks, first and last played
  const active = new Set(plays.filter((p) => p[3] === "snapshot").map((p) => p[0]));
  const dayOf = (ts: number) => localDay(ts, tz).day;
  for (const a of history.achievements) active.add(dayOf(a.unlocked_at));
  for (const g of history.games) {
    if (g.first_played_date) active.add(g.first_played_date);
    if (g.last_played_date) active.add(g.last_played_date);
  }

  const ach = new Map<string, [number, number]>();
  for (const r of achRows) {
    const c = ach.get(r[0] as string) ?? [0, 0];
    ach.set(r[0] as string, [c[0] + 1, c[1] + (r[4] !== null ? 1 : 0)]);
  }
  const items: Params[] = [];
  const creators: Params[] = [];
  const genres: Params[] = [];
  for (const g of history.games) {
    const key = `game:${g.game_id}`;
    const facts = catalog.games[g.game_id];
    const [dp, dh, du] = opts.links(g.game_id);
    const poster = facts?.poster || dp;
    const header = facts?.header || dh;
    const url = facts?.url || du;
    const [total, got] = ach.get(g.game_id) ?? [0, 0];
    const extra = pyJson({ minutes: snaps.get(latest)!.get(g.game_id) ?? 0, achievements: total, unlocked: got, last_played: g.last_played_date,
      acquired: g.acquired_date ?? null, first_played: g.first_played_date ?? null, plays: g.plays ?? null });
    const name = facts?.name ?? g.game_id;
    items.push([key, "ok", name, key, poster, header, null, null, null, url, extra, null]);
    creators.push([key, "ok", name, null, poster, null, null, null, null, url, extra]);
    for (const genre of facts?.genres ?? []) genres.push([key, genre]);
  }
  db.insertRows("watches", WATCH_COLS, watches);
  db.exec(`CREATE TABLE ${UNDATED_TABLE} AS SELECT * FROM watches WHERE est_method = 'undated'`);
  db.exec("DELETE FROM watches WHERE est_method = 'undated'");
  db.insertRows("items", ITEM_COLS, items);
  db.insertRows("creators", CREATOR_COLS, creators);
  db.insertRows("item_genres", ["item_id", "genre"], genres);
  db.exec(GENERIC_INDEXES + LOOKUP_INDEXES);
  const caps = [...(ach.size ? ["achievements"] : []), ...(genres.length ? ["genres"] : [])];
  db.setMeta("extra_capabilities", caps.join(","));
  db.setMeta("tracked_since", first);
  const years = [...new Set([...active].map((d) => +d.slice(0, 4)))].sort((a, b) => a - b);
  db.setMeta("activity_years", years.join(","));
  const sorted = [...active].sort();
  db.setMeta("activity_span", sorted.length ? `${sorted[0]},${sorted[sorted.length - 1]}` : "");
  db.setMeta("built_at", opts.builtAt ?? new Date().toISOString());
  db.setMeta("timezone", tz);
  db.exec("COMMIT");
  db.exec("ANALYZE");
  return db;
}
