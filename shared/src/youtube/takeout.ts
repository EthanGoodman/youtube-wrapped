/**
 * YouTube Takeout watch history (watch-history.json) → the records we store. Runs in the browser, so the
 * file never leaves the person's computer. A port of backend/ytw/connectors/youtube/parser.py: same
 * classification, same cleanup, same ordering and de-duplication, so the stats come out identical.
 *
 * Kept: when each video started (with its local day and UTC offset), the video id, whether it came
 * through YouTube Music or had no channel, and the export's own title/channel for each video (trimmed
 * later to the ones the public catalog can't name). Ads, ad clicks, homepage ad views, surveys and
 * community posts become `events`. Nothing else in the file is read: no search history, no
 * account details, no "products"/"activityControls" metadata.
 */
import type { Event, Label, Play } from "../records";

export const KINDS = ["video", "unavailable", "music", "ad", "ad_impression", "ad_click", "survey", "post", "other"] as const;
export type Kind = (typeof KINDS)[number];
const WATCH_KINDS: readonly Kind[] = ["video", "unavailable", "music"];
const AD_KINDS: readonly Kind[] = ["ad", "ad_impression", "ad_click"];

const ADS_MARKER = "From Google Ads";
const ZERO_WIDTH = /[​‌‍⁠﻿￼]/g;
const ODD_SPACES = /[   ]/g;
const VIDEO_ID = /[?&]v=([^&#]+)/;
const PREFIXES = ["Watched ", "Viewed ", "Visited "];
/** Click trackers and redirectors that say nothing about the advertiser. */
const TRACKER_HOSTS = ["doubleclick.net", "dartsearch.net", "clickcease.com", "googleadservices.com",
  "googlesyndication.com", "app.adjust.com", "onelink.me", "bit.ly"];
/** Python's str.strip() whitespace, which is wider than JS's trim() in a few code points. */
const PY_SPACE = /^[\s\u001c-\u001f\u0085]+|[\s\u001c-\u001f\u0085]+$/g;

interface RawEntry {
  header?: unknown;
  title?: unknown;
  titleUrl?: unknown;
  subtitles?: unknown;
  details?: unknown;
  time?: unknown;
}

export function cleanText(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  const out = s.replace(ZERO_WIDTH, "").replace(ODD_SPACES, " ").replace(PY_SPACE, "");
  return out || null;
}

export function stripPrefix(title: string): string {
  for (const p of PREFIXES) if (title.startsWith(p)) return title.slice(p.length);
  return title;
}

export function videoIdFromUrl(url: string | null): string | null {
  if (!url) return null;
  const m = VIDEO_ID.exec(url);
  return m ? m[1]! : null;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];

function isAd(e: RawEntry): boolean {
  return list(e.details).some((d) => d.name === ADS_MARKER);
}

/** Like Python's urlparse(url).netloc, lowercased and without "www.". */
function netloc(url: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url);
  return m ? m[1]!.toLowerCase() : "";
}

function host(url: string): string | null {
  let h = netloc(url);
  if (h.startsWith("www.")) h = h.slice(4);
  if (!h || TRACKER_HOSTS.some((t) => h === t || h.endsWith("." + t))) return null;
  return h;
}

/** Like Python's parse_qs(urlparse(url).query).get(key)[0]: blank values don't count. */
function queryParam(url: string, key: string): string | null {
  const q = url.split("#", 1)[0]!.split("?").slice(1).join("?");
  for (const part of q.split(/[&;]/)) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, " "));
      } catch {
        return s;
      }
    };
    if (decode(part.slice(0, eq)) === key) {
      const value = decode(part.slice(eq + 1));
      if (value) return value;
    }
  }
  return null;
}

/** Best guess at the advertiser: their channel, landing domain, or searched name. */
function brandHint(e: RawEntry, url: string | null): string | null {
  const subs = list(e.subtitles);
  const first = str(subs[0]?.name);
  if (first) return cleanText(first);
  if (!url) return null;
  const at = urlParts(url);
  if (!at) return null;
  if (onDomain(at.host, "google.com") && at.path.startsWith("/url")) {
    for (const key of ["q", "url", "adurl"]) {
      const v = queryParam(url, key);
      if (v) return host(v);
    }
  } else if (onDomain(at.host, "google.com") && at.path.startsWith("/search")) {
    return cleanText(queryParam(url, "q"));
  } else if (!onDomain(at.host, "youtube.com") && at.host !== "youtu.be") {
    return host(url);
  }
  return null;
}

/** The host (lower-case, no port or login) and path of an http(s) URL, or null. */
function urlParts(url: string): { host: string; path: string } | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? { host: u.hostname.toLowerCase(), path: u.pathname } : null;
  } catch {
    return null;
  }
}

/** Is `host` this domain or one of its subdomains? (A substring check would accept evil.com/?youtube.com.) */
function onDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith("." + domain);
}

export function classify(e: RawEntry): Kind {
  const title = str(e.title) ?? "";
  const url = str(e.titleUrl);
  if (title.startsWith("Answered survey question")) return "survey";
  if (title.startsWith("Visited ")) return "ad_click";
  if (isAd(e)) return url ? "ad" : "ad_impression";
  if ((url && url.includes("/post/")) || title.startsWith("Viewed a post")) return "post";
  if (videoIdFromUrl(url)) {
    if (e.header === "YouTube Music") return "music";
    return list(e.subtitles).length ? "video" : "unavailable";
  }
  return "other";
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

/** UTC seconds, computed the way Python's datetime.timestamp() does so the floats match bit for bit. */
export function epochOf(time: string): number {
  const m = ISO.exec(time);
  if (!m) throw new Error("unreadable timestamp");
  const [, y, mo, d, h, mi, s, frac = "", zone] = m;
  let seconds = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!) / 1000;
  if (zone !== "Z") {
    const sign = zone![0] === "-" ? -1 : 1;
    seconds -= sign * (+zone!.slice(1, 3) * 3600 + +zone!.slice(4, 6) * 60);
  }
  const micro = +frac.padEnd(6, "0");
  return (seconds * 1_000_000 + micro) / 1_000_000;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The local calendar day and UTC offset (minutes) at `epoch` in an IANA time zone. */
export function localDay(epoch: number, timeZone: string): { day: string; offsetMin: number } {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  const ms = Math.floor(epoch) * 1000;
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(ms)) if (part.type !== "literal") p[part.type] = +part.value;
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { day: `${p.year}-${pad(p.month!)}-${pad(p.day!)}`, offsetMin: Math.round((asUtc - ms) / 60_000) };
}

/** Python/SQLite string order (by code point, i.e. UTF-8 bytes), not JS's UTF-16 order. */
function codePointGreater(a: string, b: string): boolean {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done || y.done) return !x.done && !!y.done;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx > cy;
  }
}
const maxOf = (a: string | null, b: string | null): string | null =>
  a === null ? b : b === null ? a : codePointGreater(b, a) ? b : a;

interface Parsed {
  kind: Kind;
  time: string;
  epoch: number;
  index: number;
  title: string | null;
  url: string | null;
  videoId: string | null;
  channelId: string | null;
  channelName: string | null;
  brand: string | null;
  dedupeKey: string;
}

function parseEntry(e: RawEntry, time: string, index: number): Parsed {
  const kind = classify(e);
  const url = str(e.titleUrl);
  const rawTitle = str(e.title) ?? "";
  let title = cleanText(stripPrefix(rawTitle));
  let videoId: string | null = null;
  let channelId: string | null = null;
  let channelName: string | null = null;
  if (kind === "video" || kind === "unavailable" || kind === "music" || kind === "ad") videoId = videoIdFromUrl(url);
  if (kind === "video" || kind === "music") {
    const sub = list(e.subtitles)[0] ?? {};
    channelName = cleanText(str(sub.name));
    const curl = str(sub.url);
    if (curl) channelId = curl.replace(/\/+$/, "").split("/").pop() || null;
  }
  if (kind === "unavailable" && title && (title.startsWith("http") || (videoId && title.includes(videoId)))) title = null;
  const brand = AD_KINDS.includes(kind) ? brandHint(e, url) : null;
  return { kind, time, epoch: epochOf(time), index, title, url, videoId, channelId, channelName, brand,
    dedupeKey: `${time}|${url || rawTitle}` };
}

export interface ParsedTakeout {
  plays: Play[];
  events: Event[];
  /** Every watched or advertised video's title and channel as the export recorded them. */
  labels: Record<string, Label>;
  counts: Record<Kind, number>;
}

/**
 * Parse watch-history.json (already JSON.parse'd). Oldest first; on equal timestamps the file's order
 * is reversed (Takeout is newest-first), and repeated entries are dropped, all as the Python app does.
 */
export function parseTakeout(data: unknown, timeZone: string): ParsedTakeout {
  if (!Array.isArray(data)) throw new Error("not a YouTube watch history file");
  const entries: Parsed[] = [];
  data.forEach((raw: unknown, index) => {
    if (typeof raw !== "object" || raw === null) return;
    const time = str((raw as RawEntry).time);
    if (time) entries.push(parseEntry(raw as RawEntry, time, index));
  });
  entries.sort((a, b) => a.epoch - b.epoch || b.index - a.index);

  const seen = new Set<string>();
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>;
  const plays: Play[] = [];
  const events: Event[] = [];
  const watchTitle = new Map<string, string>();      // latest non-null title per watched video
  const adTitle = new Map<string, string | null>();  // MAX(title) per ad video
  const channelIds = new Map<string, string | null>();
  const channelNames = new Map<string, string | null>();

  for (const p of entries) {
    if (seen.has(p.dedupeKey)) continue;
    seen.add(p.dedupeKey);
    counts[p.kind] += 1;
    const { day, offsetMin } = localDay(p.epoch, timeZone);

    if (WATCH_KINDS.includes(p.kind)) {
      const id = p.videoId!;
      const flags: Play["flags"] = [];
      if (p.kind === "music") flags.push("music");
      if (p.kind === "unavailable") flags.push("unavailable");
      plays.push({ app: "youtube", item_id: id, day, started_at: p.epoch, tz_offset_min: offsetMin, duration_s: null, flags });
      if (p.title !== null) watchTitle.set(id, p.title);
      channelIds.set(id, maxOf(channelIds.get(id) ?? null, p.channelId));
      channelNames.set(id, maxOf(channelNames.get(id) ?? null, p.channelName));
    } else {
      if (p.kind === "ad" && p.videoId) adTitle.set(p.videoId, maxOf(adTitle.get(p.videoId) ?? null, p.title));
      events.push({
        app: "youtube", kind: p.kind as Event["kind"], item_id: p.kind === "ad" ? p.videoId : null, day,
        started_at: p.epoch, tz_offset_min: offsetMin, brand: truncate(p.brand),
        title: p.kind === "ad_click" ? truncate(withoutTracking(p.title)) : null,
      });
    }
  }

  const labels: Record<string, Label> = {};
  for (const id of new Set([...channelIds.keys(), ...adTitle.keys()])) {
    labels[id] = {
      title: truncate(watchTitle.get(id) ?? adTitle.get(id) ?? null),
      creator_id: channelIds.get(id) ?? null,
      creator: truncate(channelNames.get(id) ?? null),
    };
  }
  return { plays, events, labels, counts };
}

/**
 * An ad click's "title" is the landing page's URL, and ad URLs carry click ids and tracking codes unique
 * to that person and click. Keep the site and page only.
 */
export function withoutTracking(title: string | null): string | null {
  if (title === null || !/^https?:\/\//i.test(title)) return title;
  return title.split(/[?#]/, 1)[0]!;
}

/** Public text is capped at 500 characters by the schema. */
function truncate(s: string | null): string | null {
  return s === null ? null : [...s].slice(0, 500).join("");
}
