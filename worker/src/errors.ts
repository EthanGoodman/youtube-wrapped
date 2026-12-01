/**
 * One error shape for every API answer: `{ "error": "<code>", "detail": "<sentence for people>" }`.
 * `error` is stable for code to branch on; `detail` is safe to show as-is (never internals).
 */
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    readonly detail: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(detail);
  }
}

export const badRequest = (code: string, detail: string) => new ApiError(400, code, detail);
export const notFound = (detail = "Not found.") => new ApiError(404, "not_found", detail);
export const unauthorized = (detail = "Sign in first.") => new ApiError(401, "sign_in_required", detail);
export const forbidden = (code: string, detail: string) => new ApiError(403, code, detail);
