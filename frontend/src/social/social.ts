/* Friends, Explore and taste: what the server sends, and the calls that change who's friends with whom. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, PlatformSummary, TopResponse, fetchStats, getJson, sendJson } from "../api";

export type Relationship = "self" | "friends" | "outgoing" | "incoming" | "none";

export interface BothLove { kind: string; title: string; image: string | null; reason: string }
export interface Match { percent: number; groups: { name: string; percent: number | null }[]; both_love: BothLove[] }

export interface Person {
  username: string; display_name: string | null; avatar: string | null; account_private: boolean;
  relationship: Relationship; hours: number; match?: Match | null; since?: number; sent_at?: number;
}
export interface FriendsData { friends: Person[]; incoming: Person[]; outgoing: Person[] }
export interface ExploreData {
  has_taste: boolean;
  matches: Person[];
  same_favorite: { kind: string; title: string; count: number; people: Person[] }[];
  new: Person[];
}
export interface LeaderRow extends Person { rank: number }

export const useFriends = (enabled = true) =>
  useQuery<FriendsData, ApiError>({ queryKey: ["friends"], queryFn: () => getJson("/api/friends"), enabled, retry: false });
export const useFriendsSummary = (enabled: boolean) =>
  useQuery<{ incoming: number }>({ queryKey: ["friends-summary"], queryFn: () => getJson("/api/friends/summary"), enabled, refetchInterval: 60_000 });

/** Send, accept, decline, cancel, unfriend, block: each refreshes every list that could show the change. */
export function useRelationActions() {
  const qc = useQueryClient();
  const after = () => {
    for (const k of [["friends"], ["friends-summary"], ["explore"], ["people"], ["profile"], ["leaderboard"]]) qc.invalidateQueries({ queryKey: k });
  };
  const run = async (method: string, path: string, body?: unknown) => {
    try {
      return await sendJson<{ relationship?: Relationship }>(method, path, body);
    } finally {
      after();
    }
  };
  const u = (name: string) => encodeURIComponent(name);
  return {
    add: (name: string) => run("POST", "/api/friends/requests", { username: name }),
    accept: (name: string) => run("POST", `/api/friends/requests/${u(name)}/accept`),
    decline: (name: string) => run("POST", `/api/friends/requests/${u(name)}/decline`),
    cancel: (name: string) => run("DELETE", `/api/friends/requests/${u(name)}`),
    unfriend: (name: string) => run("DELETE", `/api/friends/${u(name)}`),
    block: (name: string) => run("POST", "/api/blocks", { username: name }),
    unblock: (name: string) => run("DELETE", `/api/blocks/${u(name)}`),
  };
}

// ------------------------------------------------------------------ your taste, sent for matching

/** Where each kind's list comes from on your shelf, and which top list holds it. */
const TASTE_SOURCES: Record<string, { path: string; sources: string[] }> = {
  show: { path: "top/channels", sources: ["netflix", "crunchyroll", "prime_video"] },
  movie: { path: "top/movies", sources: ["netflix", "prime_video"] },
  game: { path: "top/channels", sources: ["allgames", "steam", "playstation", "epic"] },
  song: { path: "top/videos", sources: ["spotify"] },
  album: { path: "top/albums", sources: ["spotify"] },
  artist: { path: "top/channels", sources: ["spotify"] },
  channel: { path: "top/channels", sources: ["youtube"] },
};
const TOP = 25;
const keyOf = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Your top 25 of each kind across your apps (most time first, each title once). Channels you only
 *  watched Shorts from are left out, the same as the favorite picker. */
export async function collectTaste(platforms: PlatformSummary[]): Promise<Record<string, { title: string; platform: string; image: string | null }[]>> {
  const have = new Set(platforms.filter((p) => p.has_data).map((p) => p.id));
  const out: Record<string, { title: string; platform: string; image: string | null }[]> = {};
  await Promise.all(Object.entries(TASTE_SOURCES).map(async ([kind, { path, sources }]) => {
    let ids = sources.filter((id) => have.has(id));
    if (kind === "game") ids = ids.includes("allgames") ? ["allgames"] : ids;
    if (!ids.length) return;
    const lists = await Promise.all(ids.map(async (id) => {
      const res = await fetchStats<TopResponse>(id, path, { range: "all", limit: TOP * 2 }).catch(() => null);
      return (res?.items ?? [])
        .filter((i) => kind !== "channel" || !(i.count > 0 && (i.shorts ?? 0) >= i.count))
        .map((i) => {
          const extra = i as unknown as Record<string, string | null | undefined>;
          return { title: (i.title ?? "").replace(/[™®©]/g, "").trim(), platform: id, image: i.avatar_url ?? i.thumb ?? extra.cover ?? null, time: i.time_s };
        });
    }));
    const seen = new Set<string>();
    out[kind] = lists.flat().sort((a, b) => b.time - a.time).filter((x) => {
      const k = keyOf(x.title);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, TOP).map(({ time: _t, ...x }) => x);
  }));
  return out;
}
