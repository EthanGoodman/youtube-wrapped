/**
 * Each person's history: one gzip file per app in R2 at history/<user_id>/<app>.json.gz, holding only
 * the allowlisted records (shared/src/records.ts). Everything is parsed with the strict schema on the
 * way in AND on the way out, so a file with any extra field is never written or served.
 */
import { App, HistoryFile } from "../../shared/src/records";

const USER_ID = /^[0-9a-f]{32}$/;
const PREFIX = "history/";

export class HistoryError extends Error {}

function userPrefix(userId: string): string {
  if (!USER_ID.test(userId)) throw new HistoryError("bad user id");
  return `${PREFIX}${userId}/`;
}

export function historyKey(userId: string, app: string): string {
  return `${userPrefix(userId)}${App.parse(app)}.json.gz`;
}

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function gunzip(body: ReadableStream): Promise<string> {
  return new Response(body.pipeThrough(new DecompressionStream("gzip"))).text();
}

/** Validate and save one app's history, replacing what was there. Throws on any record outside the allowlist. */
export async function putHistory(bucket: R2Bucket, userId: string, file: unknown): Promise<HistoryFile> {
  const parsed = HistoryFile.safeParse(file);
  if (!parsed.success) throw new HistoryError("history file does not match the schema");
  await writeHistory(bucket, userId, parsed.data);
  return parsed.data;
}

/** Save a file that has ALREADY been parsed with HistoryFile (the upload route parses it once itself). */
export async function writeHistory(bucket: R2Bucket, userId: string, file: HistoryFile): Promise<void> {
  await bucket.put(historyKey(userId, file.app), await gzip(JSON.stringify(file)), {
    httpMetadata: { contentType: "application/gzip" },
    customMetadata: { schema: String(file.schema) },
  });
}

/** One app's history, or null if there is none. */
export async function getHistory(bucket: R2Bucket, userId: string, app: string): Promise<HistoryFile | null> {
  const object = await bucket.get(historyKey(userId, app));
  if (!object) return null;
  const parsed = HistoryFile.safeParse(JSON.parse(await gunzip(object.body)));
  if (!parsed.success) throw new HistoryError("stored history does not match the schema");
  return parsed.data;
}

/** Every app key this person has history for. */
async function listKeys(bucket: R2Bucket, userId: string): Promise<string[]> {
  const prefix = userPrefix(userId);
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/** "Delete my data": one app's file, or (no app) every history file this person has. Returns how many were removed. */
export async function deleteHistory(bucket: R2Bucket, userId: string, app?: string): Promise<number> {
  const keys = app === undefined ? await listKeys(bucket, userId) : [historyKey(userId, app)];
  const existing = app === undefined ? keys : (await bucket.head(keys[0]!)) ? keys : [];
  for (let i = 0; i < existing.length; i += 1000) await bucket.delete(existing.slice(i, i + 1000));
  return existing.length;
}

/** "Download my data": exactly what's stored, by app. */
export async function exportHistory(bucket: R2Bucket, userId: string): Promise<Partial<Record<App, HistoryFile>>> {
  const out: Partial<Record<App, HistoryFile>> = {};
  for (const key of await listKeys(bucket, userId)) {
    const app = App.parse(key.slice(userPrefix(userId).length, -".json.gz".length));
    const file = await getHistory(bucket, userId, app);
    if (file) out[app] = file;
  }
  return out;
}
