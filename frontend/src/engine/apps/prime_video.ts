/**
 * Prime Video in the browser: Amazon's export covers everyone on the account, so before anything is uploaded the
 * person picks their devices and unticks titles that weren't them; only that viewing is stored. Stats are built
 * like Netflix's, with TMDB's facts looked up through the server's shared catalog.
 */
import PERSONALITIES from "../../../../shared/src/generated/personalities-prime_video.json";
import { buildPrime, primeViews } from "../../../../shared/src/prime/build";
import { type Choices, deviceKey, historyFile, readPrimeExport } from "../../../../shared/src/prime/importer";
import { playbacks, PrimeFileError, readExport, summarize } from "../../../../shared/src/prime/parser";
import { HistoryFile } from "../../../../shared/src/records";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import { KEEP_MS } from "../../../../shared/src/youtube/catalog-cache";
import { ZipRejected } from "../../../../shared/src/zip";
import { getJson, readError } from "../../data/http";
import { num, pipe, sha256 } from "../util";
import { tmdbFor } from "./tmdb";
import type { EngineApp } from "./types";

const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));

/** What was chosen at the last import, if anything is stored. */
async function previousChoice(): Promise<HistoryFile["prime_choice"]> {
  const res = await fetch("/api/history/prime_video", { credentials: "same-origin" });
  if (res.status === 404) return null;
  if (!res.ok) throw await readError(res);
  const text = new TextDecoder().decode(await pipe(await res.arrayBuffer(), new DecompressionStream("gzip")));
  return HistoryFile.parse(JSON.parse(text)).prime_choice;
}

/** The person's answer, checked against what's in the export (nothing ticked means every device). */
function parseChoices(answer: string, known: { devices: string[]; titles: string[] }): Choices {
  let raw: unknown;
  try {
    raw = JSON.parse(answer);
  } catch {
    throw new ZipRejected("That choice didn't come through. Add the file again.");
  }
  const r = raw as Partial<Choices>;
  const devices = Array.isArray(r.devices) ? r.devices.filter((d) => known.devices.includes(d)) : [];
  const skip = Array.isArray(r.skip) ? r.skip.filter((t) => known.titles.includes(t)) : [];
  return { devices: devices.length ? devices : known.devices, skip };
}

export const prime_video: EngineApp = {
  personalities: PERSONALITIES as Personalities,

  async build(SQL, history, { timeZone, onStep }) {
    const { tmdb, pending } = await tmdbFor(primeViews(history), onStep);
    onStep("Working out your stats");
    const db = buildPrime(SQL, history, tmdb, { timeZone });
    return { db, validUntil: pending ? null : Date.now() + KEEP_MS };
  },

  async read(files, { timeZone, step, ask }) {
    if (files.length !== 1) throw new ZipRejected("Add one file: the Prime Video .zip from Amazon.");
    step(`Reading ${files[0]!.name}`);
    const text = await readPrimeExport(files[0]!);
    let rows: Record<string, string>[];
    try {
      rows = readExport(text);
    } catch (e) {
      if (e instanceof PrimeFileError) throw new ZipRejected(e.message);
      throw e;
    }
    const plays = playbacks(rows);
    if (!plays.length) throw new ZipRejected("No viewing in this file. Is it the right one?");
    step(`Found ${num(plays.length)} playbacks on the account`);

    // whose is it: the person's devices (pre-ticked from last time, by keyed hash) and titles that weren't them
    const { devices, titles } = summarize(rows);
    const [{ key }, before] = await Promise.all([getJson<{ key: string }>("/api/choices/key"), previousChoice()]);
    const secret = fromHex(key);
    const hashes = new Map(await Promise.all(devices.map(async (d) => [d.key, await deviceKey(secret, d.code)] as const)));
    const known = { devices: devices.map((d) => d.key), titles: titles.map((t) => t.key) };
    const prefill = before ? {
      devices: known.devices.filter((d) => before.device_keys.includes(hashes.get(d)!)),
      skip: before.skip.filter((t) => known.titles.includes(t)),
    } : null;
    const choices = parseChoices(await ask({ kind: "prime_whose", devices, titles, choices: prefill }), known);
    const mine = new Set(choices.devices);
    step(choices.devices.length === devices.length ? "Keeping every device" : `Keeping ${num(mine.size)} of ${num(devices.length)} devices`);

    const history = await historyFile(plays, choices, timeZone, choices.devices.map((d) => hashes.get(d)!));
    step(`${num(history.plays.length)} playbacks are yours` + (choices.skip.length ? ` (${num(choices.skip.length)} ${choices.skip.length === 1 ? "title" : "titles"} left out)` : ""));
    return { history, sourceSha: await sha256(new TextEncoder().encode(text)) };
  },
};
