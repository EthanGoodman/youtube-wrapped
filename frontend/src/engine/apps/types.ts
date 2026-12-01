/** What each app computed in the browser provides to the stats engine (engine/worker.ts). */
import type { SqlJsStatic } from "sql.js";
import type { HistoryFile } from "../../../../shared/src/records";
import type { Db } from "../../../../shared/src/stats/db";
import type { Personalities } from "../../../../shared/src/stats/wrapped";
import type { Question } from "../protocol";

export interface BuildContext {
  /** This person's cache key for the app ("<user id>:<app>"). */
  key: string;
  timeZone: string;
  onStep: (line: string) => void;
}

export interface Built {
  db: Db;
  /** Keep the built database until then (ms), or null when something couldn't be looked up (rebuild next visit). */
  validUntil: number | null;
}

export interface ImportContext {
  key: string;
  timeZone: string;
  /** A line for the import's progress; throws when the person cancelled. */
  step: (line: string) => void;
  /** Ask the person to choose (e.g. whose profile); resolves with their choice. */
  ask: (question: Question) => Promise<string>;
}

export interface Imported {
  /** The minimized history to store for the person. */
  history: HistoryFile;
  /** SHA-256 of what was read, so the server can tell the same export apart. */
  sourceSha: string;
}

export interface EngineApp {
  personalities: Personalities;
  /** The stats database from the stored history, looking titles up as needed. */
  build(SQL: SqlJsStatic, history: HistoryFile, ctx: BuildContext): Promise<Built>;
  /** The person's export files, read in this browser, into the history to store (apps read from a file). */
  read?(files: File[], ctx: ImportContext): Promise<Imported>;
  /** Have the server check the person's library and update their history (apps read through a sign-in). */
  sync?(ctx: ImportContext): Promise<void>;
  /** Background upkeep after a load (e.g. refreshing catalog facts nearing expiry). */
  refresh?(key: string): Promise<void>;
}
