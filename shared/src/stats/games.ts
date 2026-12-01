/**
 * Games-only stats: achievements, and the past told by real unlocks (no invented hours). Playtime uses the shared
 * lists and pages (items = creators = games). Port of stats/games.py; reads the game_achievements table.
 */
import { type Db, num, type Value } from "./db";
import type { Range } from "./common";
import { cmpStr, dayNumber, localIso, pyRound } from "./py";
import { localDay } from "../youtube/takeout";

const TABLE = "game_achievements";

const has = (db: Db) => db.hasTable(TABLE);

/** A moment in the person's time zone: Python's datetime.fromtimestamp(ts, tz). */
interface Local { iso: string; day: string; hour: number; time: string; dow: number; month: string; year: number; ts: number }
function local(ts: number, tz: string): Local {
  const iso = localIso(ts, localDay(ts, tz).offsetMin);
  const day = iso.slice(0, 10);
  return { iso, day, hour: +iso.slice(11, 13), time: iso.slice(11, 19), dow: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7,
    month: day.slice(0, 7), year: +day.slice(0, 4), ts };
}

type GameCard = Record<string, unknown> & { key: string };

function games(db: Db, keys: string[]): Map<string, GameCard> {
  const out = new Map<string, GameCard>();
  if (!keys.length) return out;
  for (const r of db.rows(`SELECT item_id, title, thumb_small, thumb_large, extra FROM items WHERE item_id IN (${keys.map(() => "?").join(",")})`, keys)) {
    out.set(String(r.item_id), { key: String(r.item_id), title: r.title, poster: r.thumb_small, header: r.thumb_large,
      ...(JSON.parse(String(r.extra ?? "{}")) as Record<string, unknown>) });
  }
  return out;
}
const cardOf = (m: Map<string, GameCard>, k: string): GameCard => m.get(k) ?? { key: k };

/** (game key, api, name, description, local time, rarity, kind) */
type Unlock = [key: string, api: string, name: Value, desc: Value, at: Local, rarity: number | null, kind: Value];

function unlocks(db: Db, tz: string, r?: Range): Unlock[] {
  if (!has(db)) return [];
  const rows = db.tuples(`SELECT game, api, name, description, unlocked, rarity, kind FROM ${TABLE} WHERE unlocked IS NOT NULL ORDER BY unlocked, game, api`)
    .map(([g, a, n, d, ts, rr, k]): Unlock => [`game:${g}`, String(a), n ?? null, d ?? null, local(num(ts), tz), rr === null || rr === undefined ? null : Number(rr), k ?? null]);
  return r ? rows.filter((x) => r.start <= x[4].day && x[4].day <= r.end) : rows;
}

function card(m: Map<string, GameCard>, x: Unlock) {
  return { game: cardOf(m, x[0]), api: x[1], name: x[2] || x[1], description: x[3], unlocked: x[4].iso, rarity: x[5], kind: x[6] };
}

/** Python's min(…, key=(-count, key…)): the most, ties to the smallest key. */
function most<K extends string>(counts: Map<K, number>, cmp: (a: K, b: K) => number): [K, number] | null {
  let best: [K, number] | null = null;
  for (const [k, n] of counts) if (!best || n > best[1] || (n === best[1] && cmp(k, best[0]) < 0)) best = [k, n];
  return best;
}

export function achievementsSummary(db: Db, r: Range, tz: string) {
  if (!has(db)) return { unlocked: 0, per_month: [], best_day: null, rarest: [], recent: [], perfect: [], total: 0 };
  const rows = db.tuples(`SELECT game, api, name, description, unlocked, rarity FROM ${TABLE} WHERE unlocked IS NOT NULL ORDER BY unlocked, game, api`)
    .map(([a, api, name, desc, ts, rarity]) => ({ key: `game:${a}`, api: String(api), name, desc, ts: num(ts), rarity: rarity === null ? null : Number(rarity), at: local(num(ts), tz) }));
  const inr = rows.filter((x) => r.start <= x.at.day && x.at.day <= r.end);
  const perMonth = new Map<string, number>();
  const perDay = new Map<string, number>();
  for (const x of inr) {
    perMonth.set(x.at.month, (perMonth.get(x.at.month) ?? 0) + 1);
    const k = `${x.at.day}\u0000${x.key}`;
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }
  const best = most(perDay, (a, b) => cmpStr(a, b));
  const g = games(db, [...new Set(inr.map((x) => x.key))].sort(cmpStr));
  const c = (x: typeof inr[number]) => ({ game: cardOf(g, x.key), api: x.api, name: x.name, description: x.desc, unlocked: x.at.iso, rarity: x.rarity });
  const rarest = inr.filter((x) => x.rarity !== null).sort((a, b) => a.rarity! - b.rarity! || a.ts - b.ts || cmpStr(a.key, b.key)).slice(0, 5);
  const perfect: [string, number, Local][] = [];
  for (const [appid, n, got, last] of db.tuples(`SELECT game, COUNT(*), COUNT(unlocked), MAX(unlocked) FROM ${TABLE} GROUP BY game`)) {
    if (n && n === got) {
      const at = local(num(last), tz);
      if (r.start <= at.day && at.day <= r.end) perfect.push([`game:${appid}`, num(n), at]);
    }
  }
  const pg = games(db, perfect.map((p) => p[0]));
  const bestKey = best ? best[0].split("\u0000") : null;
  return {
    unlocked: inr.length,
    total: num(db.value(`SELECT COUNT(*) FROM ${TABLE}`)),
    per_month: [...perMonth].sort((a, b) => cmpStr(a[0], b[0])).map(([month, count]) => ({ month, count })),
    best_day: best && bestKey ? { date: bestKey[0], game: cardOf(games(db, [bestKey[1]!]), bestKey[1]!), count: best[1] } : null,
    rarest: rarest.map(c),
    recent: inr.slice(-12).reverse().map(c),
    perfect: perfect.sort((a, b) => b[2].ts - a[2].ts || cmpStr(b[0], a[0]))
      .map(([k, n, when]) => ({ game: cardOf(pg, k), achievements: n, completed: when.iso })),
  };
}

export function gameAchievements(db: Db, key: string, tz: string) {
  if (!has(db) || !key.startsWith("game:") || !key.slice(5)) return null;
  const items = db.tuples(`SELECT api, name, description, unlocked, rarity FROM ${TABLE} WHERE game = ?`, [key.slice(5)])
    .map(([a, n, d, u, rr]) => ({ api: a as string, name: (n || a) as string, description: d, unlocked: u ? local(num(u), tz).iso : null,
      rarity: rr === null ? null : Number(rr) }));
  items.sort((x, y) => Number(x.unlocked === null) - Number(y.unlocked === null) || cmpStr(x.unlocked ?? "", y.unlocked ?? "")
    || (x.rarity ?? 101) - (y.rarity ?? 101) || cmpStr(x.api, y.api));
  const got = items.filter((i) => i.unlocked).length;
  return { key, total: items.length, unlocked: got, pct: items.length ? got / items.length : null, achievements: items };
}

function tracked(db: Db, r: Range) {
  const [s, d] = db.one("SELECT COALESCE(SUM(est_s), 0), COUNT(DISTINCT local_date) FROM watches WHERE local_date BETWEEN ? AND ?", [r.start, r.end])!;
  return { est_s: num(s), days: num(d) };
}

function streak(days: string[]) {
  let best: { days: number; start: string; end: string } | null = null;
  let start = "";
  let prev: string | null = null;
  let run = 0;
  for (const d of days) {
    run = prev && dayNumber(d) - dayNumber(prev) === 1 ? run + 1 : 1;
    if (run === 1) start = d;
    if (!best || run > best.days) best = { days: run, start, end: d };
    prev = d;
  }
  return best;
}

export function activity(db: Db, r: Range, tz: string) {
  const rows = unlocks(db, tz, r);
  const perDay = new Map<string, number>();
  const perGame = new Map<string, number>();
  const hours = Array(24).fill(0) as number[];
  const weekdays = Array(7).fill(0) as number[];
  for (const x of rows) {
    perDay.set(x[4].day, (perDay.get(x[4].day) ?? 0) + 1);
    perGame.set(x[0], (perGame.get(x[0]) ?? 0) + 1);
    hours[x[4].hour]! += 1;
    weekdays[x[4].dow]! += 1;
  }
  const order = [...perGame].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).slice(0, 10);
  const g = games(db, order.map(([k]) => k));
  return { unlocks: rows.length, active_days: perDay.size, games: perGame.size,
    top_games: order.map(([k, n], i) => ({ game: cardOf(g, k), unlocks: n, rank: i + 1 })),
    days: [...perDay].sort((a, b) => cmpStr(a[0], b[0])).map(([date, count]) => ({ date, count })),
    hours, weekdays, tracked: tracked(db, r) };
}

export function timeline(db: Db, tz: string) {
  const span = new Map<string, [string, string, number]>();
  for (const x of unlocks(db, tz)) {
    const s = span.get(x[0]);
    if (!s) span.set(x[0], [x[4].day, x[4].day, 1]);
    else { s[1] = x[4].day; s[2] += 1; }
  }
  const keys = db.tuples("SELECT item_id FROM items").map(([k]) => String(k));
  const g = games(db, keys);
  const genres = new Map<string, string[]>();
  for (const [k, genre] of db.tuples("SELECT item_id, genre FROM item_genres ORDER BY item_id, genre")) {
    if (!genres.has(String(k))) genres.set(String(k), []);
    genres.get(String(k))!.push(String(genre));
  }
  const out = keys.map((k) => {
    const c = g.get(k)!;
    const s = span.get(k);
    return { game: c, minutes: (c.minutes as number) || 0, genres: genres.get(k) ?? [], first_unlock: s ? s[0] : null, last_unlock: s ? s[1] : null,
      unlocks: s ? s[2] : 0, achievements: (c.achievements as number) || 0, acquired: c.acquired ?? null, last_played: c.last_played ?? null,
      first_played: c.first_played ?? null, plays: c.plays ?? null };
  });
  const first = (t: typeof out[number]) => {
    const ds = [t.first_unlock, t.first_played as string | null].filter((d): d is string => Boolean(d));
    return ds.length ? ds.sort(cmpStr)[0]! : null;
  };
  out.sort((a, b) => {
    const fa = first(a);
    const fb = first(b);
    return Number(fa === null) - Number(fb === null) || cmpStr(fa ?? "", fb ?? "") || b.minutes - a.minutes || cmpStr(a.game.key, b.game.key);
  });
  return out.filter((t) => t.minutes || t.unlocks);
}

export function years(db: Db, tz: string) {
  const by = new Map<number, Unlock[]>();
  for (const x of unlocks(db, tz)) {
    if (!by.has(x[4].year)) by.set(x[4].year, []);
    by.get(x[4].year)!.push(x);
  }
  const trackedBy = new Map(db.tuples("SELECT substr(local_date, 1, 4), SUM(est_s), COUNT(DISTINCT local_date) FROM watches GROUP BY 1")
    .map(([y, s, d]) => [Number(y), [num(s), num(d)] as [number, number]]));
  const g = games(db, [...new Set([...by.values()].flat().map((x) => x[0]))].sort(cmpStr));
  return [...new Set([...by.keys(), ...trackedBy.keys()])].sort((a, b) => a - b).map((y) => {
    const xs = by.get(y) ?? [];
    const count = new Map<string, number>();
    for (const x of xs) count.set(x[0], (count.get(x[0]) ?? 0) + 1);
    const top = most(count, cmpStr);
    return { year: y, unlocks: xs.length, active_days: new Set(xs.map((x) => x[4].day)).size, games: count.size,
      top: top ? { game: cardOf(g, top[0]), unlocks: top[1] } : null,
      tracked_s: trackedBy.get(y)?.[0] ?? 0, tracked_days: trackedBy.get(y)?.[1] ?? 0 };
  });
}

export function records(db: Db, tz: string, r: Range | null = null) {
  const rows = unlocks(db, tz, r ?? undefined);
  const g = games(db, [...new Set(rows.map((x) => x[0]))].sort(cmpStr));
  const perDay = new Map<string, number>();
  for (const x of rows) {
    const k = `${x[4].day}\u0000${x[0]}`;
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }
  const best = most(perDay, cmpStr);
  const night = rows.filter((x) => x[4].hour < 5);
  const morning = rows.filter((x) => x[4].hour >= 5 && x[4].hour < 10);
  const rare = rows.filter((x) => x[5] !== null).sort((a, b) => a[5]! - b[5]! || a[4].ts - b[4].ts);
  let fastest: Record<string, unknown> & { key: string; days: number } | null = null;
  if (has(db)) {
    for (const [game, n, got, lo, hi] of db.tuples(`SELECT game, COUNT(*), COUNT(unlocked), MIN(unlocked), MAX(unlocked) FROM ${TABLE} GROUP BY game`)) {
      const done = hi ? local(num(hi), tz).day : null;
      if (num(n) >= 5 && n === got && done && (r === null || (r.start <= done && done <= r.end))) {
        const d = dayNumber(done) - dayNumber(local(num(lo), tz).day) + 1;
        const key = `game:${game}`;
        if (!fastest || d < fastest.days || (d === fastest.days && cmpStr(key, fastest.key) < 0)) fastest = { key, days: d, achievements: num(n), completed: done };
      }
    }
  }
  if (fastest) fastest.game = cardOf(games(db, [fastest.key]), fastest.key);
  const plats = rows.filter((x) => x[6] === "platinum");
  let sessions: number | null = null;
  let mostSessions: unknown = null;
  let longest: unknown = null;
  if (r === null) {   // lifetime counts: only for all time
    const all = games(db, db.tuples("SELECT item_id FROM items").map(([k]) => String(k)));
    const played = [...all].filter(([, c]) => c.plays);
    if (played.length) {
      const [, c] = played.reduce((a, b) => ((b[1].plays as number) > (a[1].plays as number) || ((b[1].plays === a[1].plays) && cmpStr(b[0], a[0]) > 0) ? b : a));
      mostSessions = { game: c, plays: c.plays };
      const avg = played.filter(([, x]) => (x.plays as number) >= 10 && x.minutes).map(([k, x]) => [k, x, (x.minutes as number) / (x.plays as number)] as const);
      if (avg.length) {
        const [, x, m] = avg.reduce((a, b) => (b[2] > a[2] || (b[2] === a[2] && cmpStr(b[0], a[0]) > 0) ? b : a));
        longest = { game: x, minutes: pyRound(m), plays: x.plays };
      }
      sessions = played.reduce((s, [, x]) => s + (x.plays as number), 0);
    }
  }
  const [lo, hi] = r ? [r.start, r.end] : ["0000-01-01", "9999-12-31"];
  const day = db.one("SELECT local_date, video_id, est_s FROM watches WHERE local_date BETWEEN ? AND ? ORDER BY est_s DESC, local_date LIMIT 1", [lo, hi]);
  const bestKey = best ? best[0].split("\u0000") : null;
  const byTime = (a: Unlock, b: Unlock) => cmpStr(a[4].time, b[4].time) || a[4].ts - b[4].ts;
  return {
    unlocks: rows.length,
    rarest: rare.slice(0, 3).map((x) => card(g, x)),
    best_day: best && bestKey ? { date: bestKey[0], game: cardOf(g, bestKey[1]!), count: best[1] } : null,
    latest_night: night.length ? card(g, night.reduce((a, b) => (byTime(b, a) > 0 ? b : a))) : null,
    earliest_morning: morning.length ? card(g, morning.reduce((a, b) => (byTime(b, a) < 0 ? b : a))) : null,
    fastest_perfect: fastest,
    streak: streak([...new Set(rows.map((x) => x[4].day))].sort()),
    tracked_best_day: day ? { date: day[0], game: cardOf(games(db, [String(day[1])]), String(day[1])), est_s: num(day[2]) } : null,
    platinums: plats.length ? { count: plats.length, latest: card(g, plats[plats.length - 1]!) } : null,
    sessions, most_sessions: mostSessions, longest_sessions: longest,
  };
}

export function wrappedYear(db: Db, r: Range, tz: string) {
  const rows = unlocks(db, tz, r);
  const count = new Map<string, number>();
  for (const x of rows) count.set(x[0], (count.get(x[0]) ?? 0) + 1);
  const firstEver = new Map<string, string>();
  for (const x of unlocks(db, tz)) if (!firstEver.has(x[0])) firstEver.set(x[0], x[4].day);
  // a game is new this year when you first played it this year (where the platform says), else by its first unlock
  const every = games(db, db.tuples("SELECT item_id FROM items").map(([k]) => String(k)));
  const started = new Map<string, string>();
  for (const [k, c] of every) if (c.first_played) started.set(k, c.first_played as string);
  for (const [k, d] of firstEver) if (!started.has(k)) started.set(k, d);
  const fresh = [...started].filter(([, d]) => r.start <= d && d <= r.end).sort((a, b) => cmpStr(a[1], b[1]) || cmpStr(a[0], b[0])).map(([k]) => k);
  const order = [...count].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]));
  const hours = Array(24).fill(0) as number[];
  for (const x of rows) hours[x[4].hour]! += 1;
  const rec = records(db, tz, r);
  const tr = tracked(db, r);
  const topT = db.one("SELECT video_id, SUM(est_s) t FROM watches WHERE local_date BETWEEN ? AND ? GROUP BY 1 ORDER BY t DESC, 1 LIMIT 1", [r.start, r.end]);
  let busiest: number | null = null;
  if (rows.length) for (let h = 0; h < 24; h++) if (busiest === null || hours[h]! > hours[busiest]!) busiest = h;
  return {
    unlocks: rows.length, active_days: new Set(rows.map((x) => x[4].day)).size, games: count.size,
    top_games: order.slice(0, 5).map(([k, n]) => ({ game: cardOf(every, k), unlocks: n, share: n / rows.length })),
    new_games: fresh.map((k) => cardOf(every, k)),
    platinums: rec.platinums,
    rarest: rec.rarest, best_day: rec.best_day, streak: rec.streak, latest_night: rec.latest_night,
    busiest_hour: busiest,
    hours, perfect: achievementsSummary(db, r, tz).perfect,
    tracked: tr.est_s && topT ? { ...tr, top: games(db, [String(topT[0])]).get(String(topT[0])) ?? null } : null,
    counts: Object.fromEntries(count), new: fresh.filter((k) => count.has(k)), unlock_times: rows.map((x) => x[4]), rarities: rows.map((x) => x[5]),
  };
}
