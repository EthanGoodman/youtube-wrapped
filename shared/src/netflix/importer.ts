/**
 * From Netflix files to the history file that's stored: real viewing only (trailers and previews dropped), and
 * of each viewing only the title, the day, and (full export) the start time and how long it played. Profile
 * names, devices and countries never leave the browser.
 */
import { type HistoryFile, type Label, type Play, SCHEMA_VERSION } from "../records";
import { isZip, readFromZip, ZipRejected } from "../zip";
import type { View } from "./parser";

/** The full export's viewing history, inside Netflix's .zip (CONTENT_INTERACTION/ViewingActivity.csv). */
export const VIEWING_ACTIVITY = "ViewingActivity.csv";
const MAX_CSV = 256 * 1024 * 1024;

/** Each file's text: ViewingActivity.csv out of the full export's .zip, or a .csv as it is. */
export async function readNetflixFiles(files: Blob[]): Promise<string[]> {
  if (!files.length) throw new ZipRejected("Choose a Netflix file to add.");
  const decoder = new TextDecoder();
  return Promise.all(files.map(async (f) => {
    if (await isZip(f)) {
      const data = await readFromZip(f, VIEWING_ACTIVITY);
      if (!data) throw new ZipRejected(`This .zip has no ${VIEWING_ACTIVITY}. Use the .zip from Netflix's "Download your personal information".`);
      return decoder.decode(data);
    }
    if (f.size > MAX_CSV) throw new ZipRejected("This file is too big to be a Netflix viewing history; is it the right one?");
    return decoder.decode(await f.arrayBuffer());
  }));
}

/** A title's id: a short hash of exactly what Netflix wrote (titles have no id of their own; slugs can collide). */
export async function titleId(title: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(title)));
  return "nf:" + [...d.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Plays oldest first; same-day plays keep the file's order (the quick download has no times). */
export async function historyFile(views: View[]): Promise<HistoryFile> {
  const real = views.filter((v) => !v.supplemental);
  const ids = new Map<string, string>();
  for (const t of new Set(real.map((v) => v.title))) ids.set(t, await titleId(t));
  const plays: Play[] = real.map((v) => ({
    app: "netflix", item_id: ids.get(v.title)!, day: v.local_date, started_at: v.started_at, tz_offset_min: v.tz_offset_min,
    duration_s: v.duration_s, flags: [],
  }));
  const labels: Record<string, Label> = {};
  for (const [title, id] of ids) labels[id] = { title: [...title].slice(0, 500).join(""), creator_id: null, creator: null };
  return { schema: SCHEMA_VERSION, app: "netflix", plays, games: [], snapshots: [], achievements: [], events: [], labels, prime_choice: null };
}
