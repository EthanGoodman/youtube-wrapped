/**
 * Stats: every page asks here, never builds an /api URL itself. Each request names the app, the stats path
 * ("overview", "top/channels", "wrapped/2024") and its query; it's answered by the stats engine in this
 * browser for apps computed here (Worker build), or by the Python app's /api otherwise.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BROWSER_APPS } from "../../../shared/src/browser-apps";
import type { Filters } from "../filters";
import { toQuery, useFilters } from "../filters";
import { DEFAULT_PLATFORM, usePlatformId } from "../platform";
import { type ApiError, getJson } from "./http";

export type Query = Record<string, string | number | undefined>;

function queryString(q: Query): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined) p.set(k, String(v));
  return p.toString();
}

/** One stats answer. `query` is the stats API's query string (range, metric, buckets, limit…). */
export async function fetchStats<T>(app: string, path: string, query: string | Query = ""): Promise<T> {
  const qs = typeof query === "string" ? query : queryString(query);
  if (__ON_WORKER__ && BROWSER_APPS.includes(app)) {
    const { ask } = await import("../engine/client");
    return ask<T>({ kind: "stats", app, path, query: qs });
  }
  return getJson<T>(`/api/${path}?${qs ? `${qs}&` : ""}platform=${encodeURIComponent(app)}`);
}

/** A stats answer for the current app, with the page's filters applied. Keeps the previous answer while refetching. */
export function useStats<T>(path: string, extra: Query = {}, opts: { enabled?: boolean; filters?: Filters } = {}) {
  const { filters: urlFilters } = useFilters();
  const app = usePlatformId() ?? DEFAULT_PLATFORM;
  const qs = toQuery(opts.filters ?? urlFilters, extra);
  return useQuery<T, ApiError>({
    queryKey: ["stats", app, path, qs],
    queryFn: () => fetchStats<T>(app, path, qs),
    placeholderData: keepPreviousData,
    enabled: opts.enabled ?? true,
  });
}

/** What the current app's data covers (dates, years, capabilities). */
export function useMeta<T>() {
  const app = usePlatformId() ?? DEFAULT_PLATFORM;
  return useQuery<T, ApiError>({
    queryKey: ["stats", app, "meta"],
    queryFn: () => fetchStats<T>(app, "meta"),
    staleTime: 60_000,
  });
}
