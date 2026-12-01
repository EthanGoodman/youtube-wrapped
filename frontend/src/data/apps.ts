/**
 * The shelf: every app, with a headline for the ones this person has data for, and hours per year across
 * them. From the Python app's /api/platforms and /api/hub/years, or, on the Worker, from the apps the
 * person has stored (GET /api/apps) with the headline worked out by the stats engine.
 */
import { useQuery } from "@tanstack/react-query";
import { BROWSER_APPS, DROPPED_CAPABILITIES } from "../../../shared/src/browser-apps";
import PLATFORMS from "../../../shared/src/generated/platforms.json";
import { type PlatformInfo, registerPlatforms } from "../platform";
import { ApiError, getJson } from "./http";

export interface PlatformSummary extends PlatformInfo {
  has_data: boolean;
  items?: number;
  est_s?: number;
  first_date?: string | null;
  last_date?: string | null;
  /** social apps (no hours): the count the shelf shows instead, e.g. { value: 3759, unit: "likes" } */
  headline?: { value: number; unit: string };
}

export interface HubYear {
  year: number;
  est_s: number;
  by_platform: Record<string, number>;
}

export interface StoredApp {
  app: string;
  imported_at: number;
  rows: number;
}

/** The apps this person has history stored for (Worker). Nothing, for someone not signed in. */
export async function storedApps(): Promise<StoredApp[]> {
  try {
    return await getJson<StoredApp[]>("/api/apps");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return [];
    throw e;
  }
}

async function workerPlatforms(): Promise<PlatformSummary[]> {
  const { ask } = await import("../engine/client");
  const stored = new Set((await storedApps()).map((a) => a.app));
  return Promise.all(PLATFORMS.map(async (p) => {
    const here = BROWSER_APPS.includes(p.id);
    const base = { ...p, implemented: here, issue: here ? null : p.issue,
      capabilities: p.capabilities.filter((c) => !DROPPED_CAPABILITIES.includes(c)), has_data: false } as PlatformSummary;
    if (!here || !stored.has(p.id)) return base;
    return { ...base, ...await ask<Omit<PlatformSummary, keyof PlatformInfo>>({ kind: "headline", app: p.id }) };
  }));
}

async function workerHubYears(): Promise<HubYear[]> {
  const apps = (await storedApps()).map((a) => a.app);
  if (!apps.length) return [];
  const { ask } = await import("../engine/client");
  return ask<HubYear[]>({ kind: "hub_years", apps });
}

/** All platforms, with a headline for the ones that have data (the shelf). */
export function usePlatforms() {
  return useQuery<PlatformSummary[], ApiError>({
    queryKey: ["platforms"],
    queryFn: async () => {
      const list = __ON_WORKER__ ? await workerPlatforms() : await getJson<PlatformSummary[]>("/api/platforms");
      registerPlatforms(list.map((p) => p.id));
      return list;
    },
  });
}

/** Hours per year across every app with data (the shelf's year boxes). */
export function useHubYears() {
  return useQuery<HubYear[], ApiError>({
    queryKey: ["hub-years"],
    queryFn: () => (__ON_WORKER__ ? workerHubYears() : getJson<HubYear[]>("/api/hub/years")),
  });
}
