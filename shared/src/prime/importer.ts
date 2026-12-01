/**
 * From Prime Video's export to the history file that's stored: only the playbacks the person said were theirs
 * (their devices, minus titles they unticked), and of each only the title, start time and seconds watched.
 * Device names never leave the browser; the choice is kept as keyed hashes so a re-import can pre-tick it.
 */
import { type HistoryFile, type Label, type Play, type PrimeChoice, SCHEMA_VERSION } from "../records";
import { pyRound } from "../stats/py";
import { localDay } from "../youtube/takeout";
import { isZip, readFromZip, ZipRejected } from "../zip";
import { cleanTitle, EXPORT_CSV, type Playback, showsIn, splitExportTitle, titleKey } from "./parser";

const MAX_CSV = 512 * 1024 * 1024;

/** Viewing History.csv's text, out of Amazon's .zip (or the .csv itself). */
export async function readPrimeExport(file: Blob): Promise<string> {
  const decoder = new TextDecoder();
  if (await isZip(file)) {
    const data = await readFromZip(file, EXPORT_CSV);
    if (!data) throw new ZipRejected(`This .zip has no ${EXPORT_CSV}. Use the Prime Video .zip from Amazon's data request.`);
    return decoder.decode(data);
  }
  if (file.size > MAX_CSV) throw new ZipRejected("This file is too big to be Prime Video's viewing history; is it the right one?");
  return decoder.decode(await file.arrayBuffer());
}

/** Which devices are yours (export device names, only in this browser) and which titles weren't you. */
export interface Choices {
  devices: string[];
  skip: string[];
}

/** A title's id: a short hash of exactly what Amazon wrote. */
export async function titleId(title: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(title)));
  return "pv:" + [...d.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A device's keyed hash (HMAC-SHA256 with the person's own key from the server), for prime_choice. */
export async function deviceKey(key: Uint8Array, device: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(device)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The person's playbacks as the history to store, oldest first. Each label keeps the export's title and, for
 * an episode, its show: the show can't always be read back from your titles alone (Amazon names some shows only
 * by their episodes, recognized across the whole account's viewing).
 */
export async function historyFile(plays: Playback[], choices: Choices, timeZone: string, deviceKeys: string[]): Promise<HistoryFile> {
  const shows = showsIn(plays.map((p) => p.title));
  const devices = new Set(choices.devices);
  const skip = new Set(choices.skip);
  const mine: { p: Playback; show: string | null }[] = [];
  for (const p of plays) {
    const [kind, show] = splitExportTitle(p.title, (n) => shows.has(n));
    const name = kind === "episode" ? show! : cleanTitle(p.title);
    if (!devices.has(p.device) || skip.has(titleKey(kind, show, name))) continue;
    mine.push({ p, show: kind === "episode" ? show : null });
  }
  mine.sort((a, b) => a.p.start - b.p.start);
  const ids = new Map<string, string>();
  for (const { p } of mine) if (!ids.has(p.title)) ids.set(p.title, await titleId(p.title));
  const out: Play[] = mine.map(({ p }) => {
    const { day, offsetMin } = localDay(p.start, timeZone);
    return { app: "prime_video", item_id: ids.get(p.title)!, day, started_at: p.start, tz_offset_min: offsetMin,
      duration_s: Math.min(pyRound(p.secs), 86_400), flags: [] };
  });
  const labels: Record<string, Label> = {};
  for (const { p, show } of mine) {
    labels[ids.get(p.title)!] ??= { title: [...p.title].slice(0, 500).join("") || null, creator_id: null,
      creator: show ? [...show].slice(0, 500).join("") : null };
  }
  const choice: PrimeChoice = { skip: [...skip].slice(0, 20_000), device_keys: deviceKeys.slice(0, 200) };
  return { schema: SCHEMA_VERSION, app: "prime_video", plays: out, games: [], snapshots: [], achievements: [], events: [], labels,
    prime_choice: choice };
}
