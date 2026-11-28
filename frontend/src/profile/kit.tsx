/* Pieces the profile, Explore and Friends pages share: the palette, a person's picture, and the
   collection sizes (from lifetime hours). */

export const INK = "#1A1714";
export const NIGHT = "#141312";
export const CREAM = "#EDE7DC";
export const PAPER = "#F4EEE3";
export const CARD = "#FBF6EC";
export const SOFT = "#5C5348";
export const MUTED = "#A39B8D";
export const MUSTARD = "#E2A93B";
export const RED = "#B8322A";
export const TEAL = "#2E6B63";
export const RULE = "#D9CFBC";

/** How big your collection is, from lifetime hours: exact thresholds, so it only ever says what's true. */
export const BINDINGS = [
  { name: "Shelf", from: 0, plank: "#CFC3AE", edge: "#A89C86", fg: INK },
  { name: "Bookcase", from: 500, plank: "#8C2F2B", edge: "#5E1C19", fg: CREAM },
  { name: "Study", from: 2500, plank: "#2F6B5E", edge: "#1C443B", fg: CREAM },
  { name: "Library", from: 10000, plank: "#6B3F22", edge: "#3E2312", fg: CREAM },
  { name: "Archive", from: 25000, plank: "#C9A227", edge: "#8E6F12", fg: INK },
  { name: "Citadel", from: 50000, plank: "#4B3B6B", edge: "#2E2343", fg: CREAM },
  { name: "Alexandria", from: 100000, plank: "#1F3F73", edge: "#122649", fg: "#E9C46A" },
];
export const bindingOf = (hours: number) => {
  const i = BINDINGS.reduce((acc, b, j) => (hours >= b.from ? j : acc), 0);
  return { ...BINDINGS[i], next: BINDINGS[i + 1] ?? null };
};

export function Avatar({ p, size = 132, ring }: { p: { avatar: string | null; username: string; display_name: string | null }; size?: number; ring?: string }) {
  const w = size > 60 ? 3 : 2;
  return p.avatar ? (
    <img src={p.avatar} alt="" className="block shrink-0 rounded-full object-cover" style={{ width: size, height: size, border: `${w}px solid ${ring ?? MUSTARD}`, background: CARD }} />
  ) : (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full font-shelf-display uppercase"
          style={{ width: size, height: size, border: `${w}px solid ${ring ?? CREAM}`, background: MUSTARD, color: INK, fontSize: size * 0.45 }}>
      {(p.display_name || p.username).charAt(0)}
    </span>
  );
}
