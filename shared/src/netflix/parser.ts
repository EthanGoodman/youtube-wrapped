/**
 * Netflix viewing history, read in the browser (port of the Python app's connectors/netflix/parser.py).
 *
 * Quick download (netflix.com/viewingactivity → Download all): NetflixViewingHistory.csv
 *   Title,Date   dates M/D/YY in the US (other regions D/M/YYYY or YYYY-MM-DD), newest first, one profile,
 *                no times or durations.
 * Full export (Account → Download your personal information): CONTENT_INTERACTION/ViewingActivity.csv
 *   Profile Name, Start Time (UTC), Duration, Attributes, Title, Supplemental Video Type, Device Type, Bookmark,
 *   Latest Bookmark, Country. Columns are looked up by name.
 *
 * Profile names, devices and countries are only used here (to pick whose viewing it is) and never kept.
 */
import { csvRecords } from "../csv";
import { cmpStr, ymd } from "../stats/py";
import { localDay } from "../youtube/takeout";

export type Format = "simple" | "full";
export const UNKNOWN_SHOW = "Unknown show";   // Netflix sometimes leaves the show name out (": Episode 5")

// A segment that names a season: "Season 2", "Part 5", "Limited Series", "Volume 1"… ("Chapter One" is NOT a
// season: Stranger Things names episodes that way)
const SEASON = /^(season|part|volume|vol\.|book|series|collection)\s+[\p{L}\p{N}_]+$|^limited series$|^miniseries$|^season \p{Nd}+ \(.*\)$/iu;
const EPISODE_NUM = /(?<![\p{L}\p{N}_])episode\s+(\p{Nd}+)(?![\p{L}\p{N}_])/iu;
const TRAILING_NUM = /^(.*\S)\s+(\p{Nd}+)$/u;

export interface View {
  source: Format;
  title: string;               // as Netflix wrote it
  show: string | null;         // null for movies
  season: string | null;
  episode: string | null;
  kind: "episode" | "movie" | "unknown";
  local_date: string;
  started_at: number | null;   // UTC seconds, full export only
  tz_offset_min: number | null;
  duration_s: number | null;   // full export only
  supplemental: string | null; // TRAILER, HOOK, … (not counted)
  attributes: string | null;
  order: number;               // position within the day
}

export function detectFormat(header: string[]): Format {
  const cols = new Set(header.map((c) => c.trim().toLowerCase()));
  if (["start time", "duration", "title"].every((c) => cols.has(c))) return "full";
  if (["title", "date"].every((c) => cols.has(c))) return "simple";
  throw new NetflixFileError(`This isn't a Netflix viewing history file (columns: ${header.join(", ")}).`);
}

export class NetflixFileError extends Error {}

export function readRows(text: string): { format: Format; rows: Record<string, string>[] } {
  const { header, rows } = csvRecords(text);
  return { format: detectFormat(header), rows };
}

/** 'mdy', 'dmy' or 'iso' for the quick file's Date column (Netflix uses the account's locale). */
export function dateOrder(values: string[]): "mdy" | "dmy" | "iso" {
  if (values.length && values.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))) return "iso";
  const firsts: number[] = [];
  const seconds: number[] = [];
  for (const v of values) {
    const parts = v.split("/");
    if (parts.length === 3) {
      firsts.push(parseInt(parts[0]!, 10));
      seconds.push(parseInt(parts[1]!, 10));
    }
  }
  return firsts.some((f) => f > 12) && !seconds.some((s) => s > 12) ? "dmy" : "mdy";
}

export function parseDate(value: string, order: "mdy" | "dmy" | "iso"): string {
  if (order === "iso") return value;
  const [a, b, yy] = value.split("/").map((x) => parseInt(x, 10)) as [number, number, number];
  let y = yy;
  if (y < 100) y += y > 70 ? 1900 : 2000;
  const [m, d] = order === "mdy" ? [a, b] : [b, a];
  const iso = ymd(y, m, d);
  if (Number.isNaN(Date.parse(iso)) || new Date(`${iso}T00:00:00Z`).getUTCDate() !== d) {
    throw new NetflixFileError(`Couldn't read the date "${value}".`);
  }
  return iso;
}

/** '01:02:03' → 3723. Empty or malformed → null. */
export function parseHms(value: string): number | null {
  const parts = value ? value.split(":") : [];
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const [h, m, s] = parts.map(Number) as [number, number, number];
  return h * 3600 + m * 60 + s;
}

function parseStart(value: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!m) throw new NetflixFileError(`Couldn't read the start time "${value}".`);
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000;
}

const segments = (title: string) => title.split(": ").map((s) => s.trim());

function isSeason(segment: string, showSegments: string[]): boolean {
  if (SEASON.test(segment)) return true;
  const m = TRAILING_NUM.exec(segment);   // "Stranger Things 5": the show's name followed by a number
  return Boolean(m && showSegments.length && m[1]!.toLowerCase() === showSegments.join(": ").toLowerCase());
}

export type Split = [show: string | null, season: string | null, episode: string | null, kind: View["kind"]];

/**
 * Split every distinct title into (show, season, episode, kind). In order:
 * 1. A season segment after the first segment: everything before it is the show, everything after the episode.
 * 2. Otherwise the show is the longest prefix (whole segments) shared by 2+ different titles.
 * 3. "Show: Episode 3" is an episode even alone.
 * 4. No colon: a movie. A one-off with a colon is 'unknown' (TMDB decides; a movie until then).
 */
export function splitTitles(titles: string[]): Map<string, Split> {
  const distinct = [...new Set(titles)].sort(cmpStr);
  const prefixCount = new Map<string, Set<string>>();
  for (const t of distinct) {
    const segs = segments(t);
    for (let k = 1; k < segs.length; k++) {
      const key = segs.slice(0, k).join(": ").toLowerCase();
      if (!prefixCount.has(key)) prefixCount.set(key, new Set());
      prefixCount.get(key)!.add(t);
    }
  }
  const out = new Map<string, Split>();
  for (const t of distinct) {
    const segs = segments(t);
    if (segs.length === 1) {
      out.set(t, [null, null, null, "movie"]);
      continue;
    }
    let seasonAt: number | null = null;
    for (let i = 1; i < segs.length - 1; i++) {
      if (isSeason(segs[i]!, segs.slice(0, i))) {
        seasonAt = i;
        break;
      }
    }
    if (seasonAt !== null) {
      out.set(t, [segs.slice(0, seasonAt).join(": "), segs[seasonAt]!, segs.slice(seasonAt + 1).join(": "), "episode"]);
      continue;
    }
    let shared: number | null = null;
    for (let k = segs.length - 1; k > 0; k--) {
      if ((prefixCount.get(segs.slice(0, k).join(": ").toLowerCase())?.size ?? 0) >= 2) {
        shared = k;
        break;
      }
    }
    if (shared) out.set(t, [segs.slice(0, shared).join(": "), null, segs.slice(shared).join(": "), "episode"]);
    else if (EPISODE_NUM.test(segs[segs.length - 1]!)) out.set(t, [segs.slice(0, -1).join(": "), null, segs[segs.length - 1]!, "episode"]);
    else out.set(t, [null, null, null, "unknown"]);
  }
  return out;
}

/** Profile names in a full export (to ask whose viewing to add); none for the quick download. */
export function profilesIn(text: string): string[] {
  const { format, rows } = readRows(text);
  if (format !== "full") return [];
  return [...new Set(rows.map((r) => r["profile name"] ?? "").filter(Boolean))].sort(cmpStr);
}

export interface Parsed {
  format: Format | "mixed";
  views: View[];
  duplicates: number;
}

/**
 * Parse and merge several history files (two accounts, or a quick download next to a full export), oldest
 * first. Titles from all files are split together, so a show seen in both is one show. A row with the same
 * title on the same day as a row in an earlier file is the same viewing showing up twice and is dropped (full
 * exports come first, so their exact times win). `profile` filters full exports to one profile.
 */
export function parseFiles(texts: string[], timeZone: string, profile: string | null = null): Parsed {
  let parsed = texts.map(readRows);
  parsed = [...parsed.filter((p) => p.format === "full"), ...parsed.filter((p) => p.format !== "full")];
  if (profile) {
    const want = profile.toLowerCase();
    parsed = parsed.map((p) => (p.format === "full" ? { ...p, rows: p.rows.filter((r) => (r["profile name"] ?? "").toLowerCase() === want) } : p));
  }
  // titles are split using real viewing only: a trailer's name ("Show: Season 4 (Trailer)") shouldn't decide
  // how anything else is read (the Python app included them; it only matters for files with trailers)
  const parts = splitTitles(parsed.flatMap((p) => p.rows.filter((r) => !r["supplemental video type"]).map((r) => r.title ?? "")
    .filter(Boolean)));
  const views: View[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const { format, rows } of parsed) {
    const fileViews: View[] = [];
    const named = (title: string): Split => {
      const [show, season, ep, kind] = parts.get(title) ?? [null, null, null, "unknown"];
      return [show !== null && !show.trim() ? UNKNOWN_SHOW : show, season, ep, kind];
    };
    if (format === "simple") {
      const order = dateOrder(rows.map((r) => r.date ?? ""));
      const n = rows.length;
      rows.forEach((r, i) => {
        if (!r.title || !r.date) return;
        const [show, season, episode, kind] = named(r.title);
        fileViews.push({ source: "simple", title: r.title, show, season, episode, kind, local_date: parseDate(r.date, order),
          started_at: null, tz_offset_min: null, duration_s: null, supplemental: null, attributes: null, order: n - i });
      });
    } else {
      rows.forEach((r, i) => {
        if (!r.title || !r["start time"]) return;
        const start = parseStart(r["start time"]);
        const [show, season, episode, kind] = named(r.title);
        const { day, offsetMin } = localDay(start, timeZone);
        fileViews.push({ source: "full", title: r.title, show, season, episode, kind, local_date: day, started_at: start,
          tz_offset_min: offsetMin, duration_s: parseHms(r.duration ?? ""), supplemental: r["supplemental video type"] || null,
          attributes: r.attributes || null, order: -i });
      });
    }
    const keys = new Set(fileViews.map((v) => `${v.title}\u0000${v.local_date}`));
    for (const v of fileViews) {
      if (seen.has(`${v.title}\u0000${v.local_date}`)) duplicates++;
      else views.push(v);
    }
    for (const k of keys) seen.add(k);
  }
  // oldest first: by day, then real start time, then the file's own order; `order` becomes the position in the day
  views.sort((a, b) => cmpStr(a.local_date, b.local_date) || (a.started_at ?? 0) - (b.started_at ?? 0) || a.order - b.order);
  let day: string | null = null;
  let pos = 0;
  for (const v of views) {
    pos = v.local_date === day ? pos + 1 : 1;
    day = v.local_date;
    v.order = pos;
  }
  const kinds = new Set(parsed.map((p) => p.format));
  const format = kinds.size === 0 ? "simple" : kinds.size === 1 ? [...kinds][0]! : "mixed";
  return { format, views, duplicates };
}
