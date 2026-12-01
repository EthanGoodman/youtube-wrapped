/**
 * The one place the page talks HTTP to its server: same-origin JSON, the CSRF token on every write, and
 * errors turned into ApiError with a sentence that's safe to show.
 */

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** A server error as one readable line. The Worker sends { error, detail }; FastAPI sends a string, or for a
 *  rejected form a list of {loc, msg} (which would otherwise show as "[object Object]"). */
export function detailText(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((d) => {
      const e = d as { loc?: (string | number)[]; msg?: string };
      const where = (e.loc ?? []).filter((x) => x !== "body").join(" ");
      return [where, e.msg].filter(Boolean).join(": ");
    }).join("; ") || fallback;
  }
  return fallback;
}

const inPage = typeof document !== "undefined";

/** The Python app's per-install token (it puts it in the page); absent on the Worker, which uses sessions. */
export const appToken: string = inPage ? document.querySelector<HTMLMetaElement>('meta[name="wrapped-token"]')?.content ?? "" : "";

/** Set by the stats engine (a Web Worker can't read cookies): the token the page handed it. */
let handedCsrf = "";
export function setCsrfToken(token: string): void {
  handedCsrf = token;
}

/** The CSRF token the server set in a cookie (readable by this page only; other sites can send the cookie but
 *  never read it, so they can't copy it into the header). */
export function csrfToken(): string {
  if (!inPage) return handedCsrf;
  const m = document.cookie.match(/(?:^|;\s*)(?:__Host-)?mms_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { ...(appToken ? { "X-Wrapped-Token": appToken } : {}), ...extra };
}

/** What to say when the server's answer has no message of its own (e.g. a gateway's error page). */
export function fallbackMessage(status: number): string {
  if (status === 429) return "The server is busy. Try again in a minute.";
  if (status >= 500) return `The server didn't manage that (error ${status}). Try again in a minute.`;
  return `That didn't work (error ${status}).`;
}

export async function readError(res: Response): Promise<ApiError> {
  let detail = "";
  let code: string | undefined;
  try {
    const body = await res.json() as { detail?: unknown; error?: unknown };
    detail = detailText(body.detail, "");
    code = typeof body.error === "string" ? body.error : undefined;
  } catch {
    /* not JSON: an error page from somewhere between here and the app */
  }
  return new ApiError(res.status, detail || fallbackMessage(res.status), code);
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: headers(), credentials: "same-origin" });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

/** A write (POST / PUT / DELETE) with a JSON body, or none. */
export async function sendJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method, credentials: "same-origin",
    headers: headers({ "X-CSRF-Token": csrfToken(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

/** A write with a raw body (a gzip file, a picture). */
export async function sendBody<T>(method: string, path: string, body: BodyInit, contentType: string, extra: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, {
    method, credentials: "same-origin", body,
    headers: headers({ "X-CSRF-Token": csrfToken(), "Content-Type": contentType, ...extra }),
  });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

/** Stream a file to the server with upload progress (XMLHttpRequest: fetch can't report it). */
export function uploadFile<T>(path: string, file: File, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", path);
    if (appToken) x.setRequestHeader("X-Wrapped-Token", appToken);
    x.setRequestHeader("X-CSRF-Token", csrfToken());
    x.setRequestHeader("X-Filename", file.name.replace(/[^\x20-\x7e]/g, "_"));
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let body: { detail?: unknown } | undefined;
      try {
        body = JSON.parse(x.responseText);
      } catch {
        /* not JSON */
      }
      if (x.status >= 200 && x.status < 300) resolve(body as T);
      else reject(new ApiError(x.status, detailText(body?.detail, x.statusText || "Upload failed")));
    };
    x.onerror = () => reject(new ApiError(0, "Upload failed: the server didn't answer"));
    x.send(file);
  });
}
