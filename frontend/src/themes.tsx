/* Per-platform settings the pages still need: how its creators are pictured, and the shelf's spine colors.
   Every platform shares one look of our own; nothing here copies a service's colors, logo or layout. */
import { PlatformInfo } from "./platform";

export type Family = "videos" | "shows";

export interface PlatformTheme {
  family: Family;
  /** creators pictured as round avatars (channels, artists, people) or 2:3 posters (shows, games) */
  creatorShape: "circle" | "poster";
  /** page colors as "r g b" for the --c-* variables, if a platform ever needs its own */
  colors?: Record<string, string>;
}

/** Apply a theme's own page colors (and remove the previous platform's). */
let applied: string[] = [];
export function applyThemeColors(theme: PlatformTheme | null) {
  const root = document.documentElement.style;
  applied.forEach((k) => root.removeProperty(k));
  applied = Object.entries(theme?.colors ?? {}).map(([k, v]) => {
    root.setProperty(`--c-${k}`, v);
    return `--c-${k}`;
  });
}

const circle = (family: Family = "videos"): PlatformTheme => ({ family, creatorShape: "circle" });
const poster = (family: Family = "videos"): PlatformTheme => ({ family, creatorShape: "poster" });

export const THEMES: Record<string, PlatformTheme> = {
  youtube: circle(), spotify: circle(), instagram: circle(), tiktok: circle(),
  netflix: poster("shows"), crunchyroll: poster("shows"), prime_video: poster("shows"),
  steam: poster(), epic: poster(), playstation: poster(), allgames: poster(),
};

/** The theme for a platform. Unknown ones get their family's default (shows if they have series). */
export function themeOf(p: Pick<PlatformInfo, "id" | "theme" | "capabilities"> | null | undefined): PlatformTheme {
  if (!p) return THEMES.youtube;
  return THEMES[p.theme] ?? THEMES[p.id] ?? (p.capabilities.includes("series") ? poster("shows") : circle());
}

/* Hub shelf: our own spine colors (not the companies' brand colors). Unlisted platforms take the next
   unused fallback, in order of hours. Every pair passes 4.5:1. */
const SHELF: Record<string, [string, string]> = {
  youtube: ["#EDE7DC", "#141312"],
  netflix: ["#B8322A", "#FFFFFF"],
  crunchyroll: ["#E58A2E", "#141312"],
  spotify: ["#3E8E5E", "#FFFFFF"],
  steam: ["#2F4A7A", "#FFFFFF"],
  epic: ["#4A4560", "#FFFFFF"],
  playstation: ["#2A4FA0", "#FFFFFF"],
  instagram: ["#A8366B", "#FFFFFF"],
  prime_video: ["#1F7A8C", "#FFFFFF"],
};
const SHELF_FALLBACK: [string, string][] = [["#7A5C99", "#FFFFFF"], ["#C9A227", "#141312"], ["#4F7F7A", "#FFFFFF"], ["#9C4F6B", "#FFFFFF"]];

/** Spine colors for platforms in shelf order (biggest first): { id: { bg, fg } }. */
export function shelfColors(ids: string[]): Record<string, { bg: string; fg: string }> {
  let next = 0;
  return Object.fromEntries(ids.map((id) => {
    const [bg, fg] = SHELF[id] ?? SHELF_FALLBACK[next++ % SHELF_FALLBACK.length];
    return [id, { bg, fg }];
  }));
}
