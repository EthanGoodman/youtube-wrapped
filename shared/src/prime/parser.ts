/**
 * Prime Video's data export, read in the browser (port of the Python app's connectors/prime_video ingest.py and
 * whose.py, account mode). Amazon's Viewing History.csv lists every playback on the account with real start
 * times and seconds watched, but not which profile played it; the person says which devices and titles were
 * theirs before anything is uploaded. Devices, places and networks are only read here and never kept.
 */
import { csvRecords } from "../csv";
import { pyRound } from "../stats/py";

export const EXPORT_CSV = "Viewing History.csv";
/** Real viewing, not trailers or promos. */
export const COUNTED = new Set(["Full", "Feature", "Live", "LiveStreaming"]);
/** Amazon fills unknown dates with 1970. */
export const EARLIEST = 946684800;
export const SEARCH_URL = "https://www.primevideo.com/search/?phrase=";

// Python's \b and \w are Unicode-aware: word characters are letters, digits and "_"
const W = "[\\p{L}\\p{N}_]";
const START = `(?<!${W})(?=${W})`;   // \b before a word
const END = `(?<=${W})(?!${W})`;     // \b after a word
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const EXPORT_SEASON = new RegExp(`^(?<left>.+?)\\s*[-–:,]?\\s*${START}(?:season\\s*|series\\s*|s)(?<n>[0-9]+)(?!${W}).*$`, "iu");
const EPISODE_WORD = new RegExp(`^episode${END}|${START}special episode${END}`, "iu");
const EXPORT_COMPLETE = new RegExp(`^(?<left>.+?)\\s*[-–:,]?\\s*${START}the complete (?<ord>${ORDINALS.join("|")}) season${END}.*$`, "iu");
const JOIN = /(?<=\S)-(?=\S)/gu;   // the hyphen Amazon puts between the episode and the show (no spaces)
// Amazon's extras on a store title: "(Extended Version)", "(2013) (With Bonus Features)", "(4K UHD)"
const EXTRAS = /\s*(?:\((?:[0-9]{4}|[^)]*(?:version|edition|cut|bonus|features|uhd|4k|hd|subtitled|dubbed)[^)]*)\)|[-–:]?\s*(?:with bonus features|bonus features|(?:extended|theatrical|unrated|special) (?:version|edition|cut)|director'?s cut|4k uhd))\s*$/iu;

/** Python's str.strip(chars). */
function stripChars(s: string, chars: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a]!)) a++;
  while (b > a && chars.includes(s[b - 1]!)) b--;
  return s.slice(a, b);
}

export function norm(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** "Prisoners (2013) (With Bonus Features)" → "Prisoners". */
export function cleanTitle(title: string): string {
  let t = title.trim();
  for (;;) {
    const u = t.replace(EXTRAS, "");
    if (u === t || !u) return t;
    t = u;
  }
}

/** "Seascape-Kitchen Nightmares" → ["Seascape", "Kitchen Nightmares"]: split at the last joining hyphen. */
function afterJoin(t: string): [string, string] | null {
  const joins = [...t.matchAll(JOIN)];
  if (!joins.length) return null;
  const j = joins[joins.length - 1]!;
  const left = t.slice(0, j.index).trim();
  const right = t.slice(j.index! + 1).trim();
  return left && right ? [left, right] : null;
}

/**
 * Show names that follow the joining hyphen in two or more different titles: those are episodes even when
 * Amazon names no season. A one-off hyphen ("Spider-Man") isn't enough, and very short names never count.
 */
export function showsIn(titles: Iterable<string>): Set<string> {
  const lefts = new Map<string, Set<string>>();
  for (const t of titles) {
    const parts = afterJoin(t.trim());
    if (parts && [...parts[1]].length >= 4) {
      const k = parts[1].toLowerCase();
      if (!lefts.has(k)) lefts.set(k, new Set());
      lefts.get(k)!.add(parts[0].toLowerCase());
    }
  }
  return new Set([...lefts].filter(([, eps]) => eps.size >= 2).map(([show]) => show));
}

export type Split = [kind: "episode" | "movie", show: string | null, season: string | null, episode: string | null];

/**
 * An export title → (kind, show, season, episode). `isShow(name)` says whether a name after the joining hyphen
 * is a show Amazon writes without a season (showsIn). "Pilot-The Boys - Season 1" → episode of The Boys,
 * Season 1, "Pilot"; "Dune" → a movie.
 */
export function splitExportTitle(title: string, isShow: (lowerName: string) => boolean): Split {
  const t = title.trim();
  let m = EXPORT_SEASON.exec(t);
  let season = m ? `Season ${parseInt(m.groups!.n!, 10)}` : null;
  if (!m) {
    const c = EXPORT_COMPLETE.exec(t);
    if (c) {
      m = c;
      season = `Season ${ORDINALS.indexOf(c.groups!.ord!.toLowerCase()) + 1}`;
    }
  }
  if (m) {
    const left = stripChars(m.groups!.left!.trim(), " -–:,");
    const parts = afterJoin(left);
    if (!parts) return ["episode", cleanTitle(left), season, null];   // "Show - Season 2" with no episode named
    return ["episode", cleanTitle(parts[1]), season, parts[0] || null];
  }
  let parts = afterJoin(t);
  if (parts && (isShow(parts[1].toLowerCase()) || EPISODE_WORD.test(parts[0]))) {   // "Episode 1-Line of Duty"
    if (EPISODE_WORD.test(parts[1])) parts = [parts[0], parts[1].split(/\s+[-–]\s+/u)[0]!.trim()];   // "X SPECIAL EPISODE-INVINCIBLE - X SPECIAL EPISODE"
    return ["episode", cleanTitle(parts[1]), null, parts[0]];
  }
  return ["movie", null, null, null];
}

const BLANK = new Set(["", "not available", "unknown", "n/a"]);
export const UNKNOWN_DEVICE = "Unknown device";
/** A column's value (rows are keyed by lower-cased column names, see csvRecords). */
const val = (r: Record<string, string>, col: string) => {
  const v = (r[col.toLowerCase()] ?? "").trim();
  return BLANK.has(v.toLowerCase()) ? "" : v;
};

/** One device's stable name in the export: Amazon's model name, else maker + model, else the browser or system. */
export function deviceLabel(r: Record<string, string>): string {
  const amz = val(r, "Amazon Device Model Name");
  if (amz) return `Amazon ${amz}`;
  const made = [val(r, "Device Manufacturer Name"), val(r, "Device Model")].filter(Boolean).join(" ");
  return made || val(r, "Browser") || val(r, "Operating System Name") || UNKNOWN_DEVICE;
}

/** "Amazon AFTSSS" → "Fire TV", "Apple IPHONE14,7" → "iPhone", "Samsung UTU700D" → "Samsung TV". */
export function friendly(label: string, osName = ""): string {
  const low = label.toLowerCase();
  const osl = osName.toLowerCase();
  if (low.startsWith("amazon aft") || low.startsWith("amazon")) return low.includes("aft") ? "Fire TV" : "Amazon device";
  if (low.includes("iphone")) return "iPhone";
  if (low.includes("ipad")) return "iPad";
  if (low.includes("appletv") || low.includes("apple tv")) return "Apple TV";
  if (low.startsWith("apple")) return "Apple device";
  if (low.startsWith("roku")) return "Roku";
  if (low.startsWith("samsung")) return osl.includes("tizen") || low.includes("tv") || !osl.startsWith("android") ? "Samsung TV" : "Samsung phone or tablet";
  if (low.startsWith("lg")) return "LG TV";
  if (["vizio", "hisense", "tcl", "sony", "mediatek", "mstar"].some((p) => low.startsWith(p))) return "Smart TV";
  if (["chrome", "firefox", "safari", "edge"].some((p) => low.startsWith(p))) return `Web browser (${label.split(/\s+/)[0]})`;
  if (low.startsWith("google") || low.includes("chromecast")) return "Google TV / Chromecast";
  if (low.startsWith("android") || osl.startsWith("android")) return "Android device";
  return label !== UNKNOWN_DEVICE ? label : "Unknown device";
}

/** What a show-or-movie tick is about: the show for an episode, the movie's own title. */
export function titleKey(kind: Split[0], show: string | null, title: string): string {
  return kind === "episode" ? `show:${(show ?? title).trim().toLowerCase()}` : `movie:${title.trim().toLowerCase()}`;
}

/** Python's datetime.fromisoformat(...).timestamp() for the export's "2021-06-17T17:07:55Z". */
export function parseUtc(s: string | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|\+00:?00)?$/.exec((s ?? "").trim());
  if (!m) return null;
  const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  return Number.isNaN(ms) ? null : ms / 1000 + (m[7] ? Number(`0.${m[7]}`) : 0);
}

export interface Playback {
  start: number;
  secs: number;
  title: string;
  /** Only used to apply the person's choice of devices; never stored. */
  device: string;
}

/** The export's rows (header checked). */
export function readExport(text: string): Record<string, string>[] {
  const { header, rows } = csvRecords(text);
  for (const col of ["Title", "Playback Start Datetime (UTC)", "Seconds Viewed", "Material Type Description"]) {
    if (!header.includes(col)) throw new PrimeFileError(`This isn't Prime Video's ${EXPORT_CSV} (no "${col}" column).`);
  }
  return rows;
}

export class PrimeFileError extends Error {}

/** Every counted playback: real viewing with a real date and some seconds watched. */
export function playbacks(rows: Record<string, string>[]): Playback[] {
  const out: Playback[] = [];
  for (const r of rows) {
    const a = parseUtc(r["playback start datetime (utc)"]);
    const v = Number(r["seconds viewed"] ?? "");   // Python float(): "" and junk count as nothing
    const s = Number.isFinite(v) ? Math.max(v, 0) : 0;
    if (a && a >= EARLIEST && s > 0 && COUNTED.has(r["material type description"] ?? "")) {
      out.push({ start: a, secs: s, title: r.title ?? "", device: deviceLabel(r) });
    }
  }
  return out;
}

export interface WhoseDevice { key: string; name: string; code: string; hours: number; plays: number; years: [number, number] | null; top: string[] }
export interface WhoseTitle { key: string; name: string; kind: "show" | "movie"; by_device: Record<string, number> }

/** Devices (with hours, years and top titles) and titles (with hours per device), for the whose-viewing checklist. */
export function summarize(rows: Record<string, string>[]): { devices: WhoseDevice[]; titles: WhoseTitle[] } {
  const counted = rows.filter((r) => COUNTED.has(r["material type description"] ?? ""));
  const shows = showsIn(counted.map((r) => r.title ?? ""));
  const dev = new Map<string, { secs: number; plays: number; years: Set<number>; titles: Map<string, number>; os: string }>();
  const titles = new Map<string, { key: string; name: string; kind: "show" | "movie"; by_device: Map<string, number> }>();
  for (const r of counted) {
    const secs = Number(r["seconds viewed"] || "0");
    const start = parseUtc(r["playback start datetime (utc)"]);
    if (!Number.isFinite(secs) || start === null) continue;
    const year = new Date(start * 1000).getUTCFullYear();
    if (secs <= 0 || year < 2000) continue;
    const label = deviceLabel(r);
    const [kind, show] = splitExportTitle(r.title ?? "", (n) => shows.has(n));
    const name = kind === "episode" ? show! : cleanTitle(r.title ?? "");
    const key = titleKey(kind, show, name);
    let d = dev.get(label);
    if (!d) dev.set(label, (d = { secs: 0, plays: 0, years: new Set(), titles: new Map(), os: "" }));
    d.secs += secs;
    d.plays += 1;
    d.years.add(year);
    d.titles.set(name, (d.titles.get(name) ?? 0) + secs);
    d.os ||= val(r, "Operating System Name");
    let t = titles.get(key);
    if (!t) titles.set(key, (t = { key, name, kind: kind === "episode" ? "show" : "movie", by_device: new Map() }));
    t.by_device.set(label, (t.by_device.get(label) ?? 0) + secs);
  }
  const devices: WhoseDevice[] = [...dev].map(([label, d]) => ({
    key: label, name: friendly(label, d.os), code: label, hours: pyRound(d.secs / 3600, 1), plays: d.plays,
    years: d.years.size ? [Math.min(...d.years), Math.max(...d.years)] : null,
    top: [...d.titles].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n),
  }));
  devices.sort((a, b) => b.hours - a.hours);
  const outTitles: WhoseTitle[] = [...titles.values()].map((t) => ({
    ...t, by_device: Object.fromEntries([...t.by_device].map(([k, v]) => [k, pyRound(v / 3600, 2)])),
  }));
  const total = (t: WhoseTitle) => Object.values(t.by_device).reduce((s, v) => s + v, 0);
  outTitles.sort((a, b) => total(b) - total(a));
  return { devices, titles: outTitles };
}
