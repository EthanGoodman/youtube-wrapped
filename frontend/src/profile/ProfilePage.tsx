/* A person's profile at /@username, drawn as their bookcase:
   - the top shelf: your favorite show, movie, game, song, album, artist and channel
   - the trophy shelf: medals counted from exact lifetime totals (nothing estimated, nothing invented)
   The collection's size (Shelf, Bookcase, Library, Archive) follows lifetime hours. Below it, cream library cards.
   The server decides what each viewer may see; the page only shows what it's sent. Your own profile is the
   editor: change things where they are and save from the bar at the bottom. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, PlatformSummary, TopResponse, appToken, csrfToken, detailText, getJson, sendJson, usePlatforms } from "../api";
import { compact, num } from "../format";
import { HubLink } from "../platform";
import { shelfColors } from "../themes";
import { useMe } from "../account/AccountPages";
import { Avatar, BINDINGS, CARD, CREAM, INK, MUSTARD, MUTED, NIGHT, PAPER, RED, SOFT, TEAL, bindingOf } from "./kit";
import { MainNav, RelationButton, TasteBand, TasteCard } from "../social/parts";
import { Match, Relationship, collectTaste } from "../social/social";

type Vis = "public" | "friends" | "private";
type Kind = "show" | "movie" | "game" | "song" | "album" | "artist" | "channel";
interface Favorite { kind?: Kind | null; title: string; subtitle: string | null; image: string | null; platform: string }
interface ProfileApp { id: string; name: string; family: string; hours: number | null; count: number | null; unit: string | null; since: string | null }
interface YearRow { year: number; hours: number; by_app: Record<string, number> }
interface Profile {
  username: string; display_name: string | null; bio: string | null; avatar: string | null; account_private: boolean;
  is_owner: boolean; banner: ProfileApp[]; favorites: Favorite[] | null; apps: ProfileApp[] | null; years: YearRow[] | null;
  visibility?: Record<string, Vis>; banner_apps?: string[];
  relationship?: Relationship; friend_count?: number; mutual_count?: number; match?: Match | null; friends_only_apps?: number;
}

/** One favorite per kind (your favorite game, show, song…), picked from every app that has that kind. */
const KINDS: Kind[] = ["show", "movie", "game", "song", "album", "artist", "channel"];
const KIND_INFO: Record<Kind, { label: string; one: string; path: string; square: boolean; sources: string[]; color: { bg: string; fg: string } }> = {
  show: { label: "Shows", one: "show", path: "top/channels", square: false, sources: ["netflix", "crunchyroll", "prime_video"], color: { bg: RED, fg: "#fff" } },
  movie: { label: "Movies", one: "movie", path: "top/movies", square: false, sources: ["netflix", "prime_video"], color: { bg: MUSTARD, fg: INK } },
  game: { label: "Games", one: "game", path: "top/channels", square: false, sources: ["allgames", "steam", "playstation", "epic"], color: { bg: "#2A4FA0", fg: "#fff" } },
  song: { label: "Songs", one: "song", path: "top/videos", square: true, sources: ["spotify"], color: { bg: TEAL, fg: "#fff" } },
  album: { label: "Albums", one: "album", path: "top/albums", square: true, sources: ["spotify"], color: { bg: "#7A5C99", fg: "#fff" } },
  artist: { label: "Artists", one: "artist", path: "top/channels", square: true, sources: ["spotify"], color: { bg: "#A8366B", fg: "#fff" } },
  channel: { label: "Channels", one: "YouTube channel", path: "top/channels", square: true, sources: ["youtube"], color: { bg: CREAM, fg: INK } },
};
/** Where a kind's choices come from: games use the combined All games list when there is one (each game once). */
function sourcesFor(kind: Kind, platforms: PlatformSummary[]): string[] {
  const have = new Set(platforms.filter((x) => x.has_data).map((x) => x.id));
  const ids = KIND_INFO[kind].sources.filter((id) => have.has(id));
  return kind === "game" && ids.includes("allgames") ? ["allgames"] : ids.filter((id) => id !== "allgames");
}
const VIS_LABEL: Record<Vis, string> = { public: "Everyone", friends: "Friends", private: "Only me" };

function useProfile(username: string) {
  return useQuery<Profile, ApiError>({ queryKey: ["profile", username], queryFn: () => getJson(`/api/profiles/${encodeURIComponent(username)}`), retry: false });
}

const hoursText = (a: ProfileApp) => (a.hours != null ? `${num(Math.round(a.hours))} hrs` : a.count != null ? `${compact(a.count)} ${a.unit ?? ""}`.trim() : "");
const short = (n: number) => (n >= 10000 ? `${Math.floor(n / 1000)}K` : n >= 1000 ? `${(Math.floor(n / 100) / 10).toString().replace(/\.0$/, "")}K` : `${n}`);

// ------------------------------------------------------------------ trophies (from exact totals)

interface Trophy { id: string; big: string; unit?: string; label: string; detail: string; bg: string; fg: string }
const APP_TIERS = [10, 100, 500, 1000, 2500, 5000, 10000];
const LIFE_TIERS = [100, 1000, 5000, 10000, 25000];

function trophiesFor(apps: ProfileApp[], years: YearRow[] | null): Trophy[] {
  const out: Trophy[] = [];
  const colors = shelfColors(apps.map((a) => a.id));
  const hoursApps = apps.filter((a) => a.hours != null);
  const total = hoursApps.reduce((s, a) => s + (a.hours ?? 0), 0);
  const life = LIFE_TIERS.filter((t) => total >= t).pop();
  if (life) out.push({ id: "life", big: short(life), unit: "hrs", label: "Lifetime", detail: `${num(life)}+ hours across every app`, bg: MUSTARD, fg: INK });
  for (const a of [...hoursApps].sort((x, y) => (y.hours ?? 0) - (x.hours ?? 0))) {
    const t = APP_TIERS.filter((x) => (a.hours ?? 0) >= x).pop();
    if (t) out.push({ id: `app-${a.id}`, big: short(t), unit: "hrs", label: a.name, detail: `${num(t)}+ hours of ${a.name}`, bg: colors[a.id].bg, fg: colors[a.id].fg });
  }
  for (const a of apps.filter((x) => x.hours == null && x.count != null)) {
    const t = [100, 1000, 5000, 10000].filter((x) => (a.count ?? 0) >= x).pop();
    if (t) out.push({ id: `count-${a.id}`, big: short(t), unit: a.unit ?? undefined, label: a.name, detail: `${num(t)}+ ${a.unit ?? "on " + a.name}`, bg: colors[a.id].bg, fg: colors[a.id].fg });
  }
  const families = new Set(apps.map((a) => a.family));
  if (["video", "music", "games", "social"].every((f) => families.has(f))) {
    out.push({ id: "every", big: "ALL", label: "Every shelf", detail: "Watching, listening, playing and posting, all on one shelf", bg: TEAL, fg: PAPER });
  }
  const collector = [8, 5, 3].find((n) => apps.length >= n);
  if (collector) out.push({ id: "collector", big: `${collector}+`, label: "Collector", detail: `${collector} or more apps on the shelf`, bg: INK, fg: CREAM });
  if (years && years.length) {
    const span = years[years.length - 1].year - years[0].year + 1;
    const decade = [20, 10, 5].find((n) => span >= n);
    if (decade) out.push({ id: "span", big: `${decade}Y`, label: "Long haul", detail: `History going back ${span} years (${years[0].year}–${years[years.length - 1].year})`, bg: RED, fg: "#fff" });
  }
  return out;
}

// ------------------------------------------------------------------ the page

export function ProfilePage({ username }: { username: string }) {
  const q = useProfile(username.toLowerCase());
  const p = q.data;
  useEffect(() => {
    document.title = p ? `${p.display_name || "@" + p.username} · My Media Shelf` : "My Media Shelf";
  }, [p]);
  return (
    <div className="min-h-screen font-shelf-sans" style={{ background: PAPER, color: INK }}>
      {q.error ? (
        <>
          <TopStrip />
          <div className="mx-auto max-w-[1200px] px-4 py-16 sm:px-12">
            <h1 className="m-0 font-shelf-display text-[64px] font-normal uppercase leading-none">No one here</h1>
            <p className="mt-3 text-[18px]">There's no profile called @{username}.</p>
          </div>
        </>
      ) : !p ? <><TopStrip /><div className="h-[60vh]" style={{ background: NIGHT }} /></> : p.is_owner ? <OwnProfile key={p.username} p={p} /> : <Shelf p={p} />}
    </div>
  );
}

/** Your shelf's numbers, as the profile shows them. */
function shelfApps(list: PlatformSummary[]) {
  return list.filter((x) => x.has_data && x.shelf !== false).map((x) => ({
    id: x.id,
    hours: x.family === "social" ? null : Math.round(((x.est_s ?? 0) / 3600) * 10) / 10,
    count: x.headline?.value ?? x.items ?? null,
    unit: x.headline?.unit ?? x.vocab.items,
    since: x.first_date ? x.first_date.slice(0, 7) : null,
  }));
}

interface Draft { display_name: string; bio: string; account_private: boolean; banner_apps: string[]; favorites: Favorite[]; visibility: Record<string, Vis> }
/** One favorite per kind, in shelf order (profiles saved under the old one-per-app rule can hold several of a kind). */
function onePerKind(favs: Favorite[]): Favorite[] {
  return KINDS.map((k) => favs.find((f) => f.kind === k)).filter((f): f is Favorite => !!f);
}
const draftOf = (p: Profile): Draft => ({
  display_name: p.display_name ?? "", bio: p.bio ?? "", account_private: p.account_private, banner_apps: p.banner_apps ?? [],
  favorites: onePerKind(p.favorites ?? []), visibility: { favorites: "public", apps: "public", years: "public", ...(p.visibility ?? {}) },
});

/** Your own profile: the shelf with its controls showing, and a save bar that's always there. */
function OwnProfile({ p }: { p: Profile }) {
  const qc = useQueryClient();
  const platforms = usePlatforms().data ?? [];
  const yearsQ = useQuery<{ year: number; est_s: number; by_platform: Record<string, number> }[]>({ queryKey: ["hub-years"], queryFn: () => getJson("/api/hub/years") });
  const mine = platforms.filter((x) => x.has_data && x.shelf !== false);
  const [d, setD] = useState<Draft>(() => draftOf(p));
  const [saved, setSaved] = useState<Draft>(() => draftOf(p));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [avatar, setAvatar] = useState(p.avatar);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const barShown = dirty || busy || !!note?.error;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const shelf = shelfApps(platforms);
  const apps: ProfileApp[] = mine.map((m) => {
    const a = shelf.find((x) => x.id === m.id)!;
    return { id: m.id, name: m.name, family: m.family ?? "", hours: a.hours, count: a.count, unit: a.unit, since: a.since };
  });
  const years: YearRow[] = (yearsQ.data ?? []).map((y) => ({
    year: y.year, hours: Math.round((y.est_s / 3600) * 10) / 10,
    by_app: Object.fromEntries(Object.entries(y.by_platform).map(([k, v]) => [k, Math.round((v / 3600) * 10) / 10])),
  }));

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      await sendJson("PUT", "/api/profile/apps", { apps: shelf, years });
      await sendJson("PUT", "/api/profile", { ...d, display_name: d.display_name.trim() || null, bio: d.bio.trim() || null });
      setSaved(d);
      setNote({ text: "Saved", error: false });
      qc.invalidateQueries({ queryKey: ["profile"] });
    } catch (e) {
      setNote({ text: e instanceof ApiError ? e.message : "Couldn't save. Try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  /** Picking or removing a favorite saves right away (like the profile picture); other edits wait for Save. */
  async function saveFavorites(favorites: Favorite[]) {
    setD((x) => ({ ...x, favorites }));
    setNote(null);
    try {
      await sendJson("PUT", "/api/profile", { ...saved, favorites, display_name: saved.display_name.trim() || null, bio: saved.bio.trim() || null });
      setSaved((x) => ({ ...x, favorites }));
      qc.invalidateQueries({ queryKey: ["profile"] });
    } catch (e) {
      setNote({ text: e instanceof ApiError ? e.message : "Couldn't save that pick. Try again.", error: true });
    }
  }

  async function upload(file: File) {
    setNote(null);
    const res = await fetch("/api/profile/avatar", {
      method: "POST", body: file,
      headers: { "X-Wrapped-Token": appToken, "X-CSRF-Token": csrfToken(), "Content-Type": "application/octet-stream" },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setNote({ text: detailText(body.detail, "That picture didn't work."), error: true });
    else { setAvatar(body.avatar); qc.invalidateQueries({ queryKey: ["profile"] }); }
  }

  const synced = useRef(false);
  useEffect(() => {
    if (synced.current || !platforms.length || !yearsQ.isSuccess) return;
    synced.current = true;
    (async () => {
      try {
        await sendJson("PUT", "/api/profile/apps", { apps: shelf, years });
        await sendJson("PUT", "/api/profile/taste", { kinds: await collectTaste(platforms) });
      } catch { /* the next visit tries again */ }
    })();
  }, [platforms, yearsQ.isSuccess]); // eslint-disable-line react-hooks/exhaustive-deps

  const view: Profile = {
    ...p, avatar, display_name: d.display_name || null, bio: d.bio || null, account_private: d.account_private,
    banner: d.banner_apps.map((id) => apps.find((a) => a.id === id)).filter((a): a is ProfileApp => !!a),
    favorites: d.favorites, apps, years,
  };
  return (
    <div className={barShown ? "pb-24" : ""}>
      <Shelf p={view} edit={{ d, setD, setFavorites: saveFavorites, mine, all: platforms, apps, upload }} />
      {/* only there while there's something to save (or a save that failed); slides away once it's saved or undone */}
      <div aria-hidden={!barShown}
           className="fixed inset-x-0 bottom-0 z-40 border-t-[3px] pb-[env(safe-area-inset-bottom)] motion-reduce:!transition-none"
           style={{
             background: INK, borderColor: MUSTARD, transform: barShown ? "translateY(0)" : "translateY(110%)",
             // hidden bars can't be tabbed into; visibility flips after the slide-out finishes
             visibility: barShown ? "visible" : "hidden",
             transition: barShown ? "transform 200ms ease-out" : "transform 200ms ease-in, visibility 0s linear 200ms",
           }}>
        <div className="mx-auto flex max-w-[1344px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-12">
          <span role="status" className="font-shelf-mono text-[13px] uppercase" style={{ color: note?.error ? "#F08A7E" : MUSTARD }}>
            {note?.error ? note.text : "Unsaved changes"}
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => { setD(saved); setNote(null); }}
                    className="shelf-focus h-11 border-2 px-4 text-[15px] font-bold disabled:opacity-40" style={{ borderColor: CREAM, color: CREAM }}>{dirty ? "Discard" : "OK"}</button>
            <button type="button" disabled={!dirty || busy} onClick={save}
                    className="shelf-focus h-11 px-6 text-[15px] font-bold disabled:opacity-40" style={{ background: MUSTARD, color: INK }}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface Edit {
  d: Draft; setD: (d: Draft) => void; setFavorites: (f: Favorite[]) => void; mine: PlatformSummary[]; all: PlatformSummary[]; apps: ProfileApp[]; upload: (f: File) => void;
}

/** The profile itself. With `edit`, the owner's controls show in place. */
function Shelf({ p, edit }: { p: Profile; edit?: Edit }) {
  const apps = p.apps ?? [];
  const total = apps.reduce((s, a) => s + (a.hours ?? 0), 0);
  const binding = bindingOf(total);
  const trophies = useMemo(() => trophiesFor(apps, p.years), [apps, p.years]);
  const vis = (key: string): Vis => edit?.d.visibility[key] ?? "public";
  const setVis = (key: string, v: Vis) => edit && edit.setD({ ...edit.d, visibility: { ...edit.d.visibility, [key]: v } });
  const hiddenAll = !edit && p.favorites === null && p.apps === null && p.years === null;
  const locked = hiddenAll && p.account_private && p.relationship !== "friends";
  const showTop = (p.favorites?.length ?? 0) > 0 || !!edit;
  const name = p.display_name || p.username;
  // someone you're not friends with yet: what you share comes first, big
  const band = !edit && p.relationship !== "friends" && p.relationship !== "self" && !locked && p.match ? <TasteBand name={name} m={p.match} /> : null;

  const shelves = (
    <>
          {hiddenAll && !locked && (
            <p className="mt-10 inline-block border-2 px-5 py-4 text-[17px]" style={{ borderColor: MUSTARD, color: CREAM }}>
              Nothing on this shelf is shared with you yet.
            </p>
          )}
          {locked && <LockedShelf name={name} />}

          {showTop && p.favorites !== null && (
            <ShelfRow label="Top shelf" binding={binding} wrap control={edit && <VisPicker dark value={vis("favorites")} onChange={(v) => setVis("favorites", v)} label="Who sees your top shelf" />}>
              {edit ? (
                // your own shelf: one slot per kind you have something for
                KINDS.filter((k) => sourcesFor(k, edit.all).length).map((k) => {
                  const f = edit.d.favorites.find((x) => x.kind === k);
                  const setPick = (v: Favorite | null) => {
                    const rest = edit.d.favorites.filter((x) => x.kind !== k);
                    const next = v ? [...rest, v] : rest;
                    edit.setFavorites(next.sort((x, y) => KINDS.indexOf(x.kind as Kind) - KINDS.indexOf(y.kind as Kind)));
                  };
                  const sources = sourcesFor(k, edit.all);
                  return f
                    ? <Cover key={k} f={f} sources={sources} onRemove={() => setPick(null)} onChange={(v) => setPick(v)} />
                    : <AddFavorite key={k} kind={k} sources={sources} onPick={setPick} />;
                })
              ) : (p.favorites ?? []).map((f, i) => <Cover key={`${f.kind}-${i}`} f={f} />)}
            </ShelfRow>
          )}


          {p.apps !== null && trophies.length > 0 && (
            <ShelfRow label="Trophies" binding={binding}>
              {trophies.map((t) => <Medal key={t.id} t={t} />)}
            </ShelfRow>
          )}
    </>
  );

  return (
    <>
      {/* ---------------- the bookcase ---------------- */}
      <div style={{ background: NIGHT, color: CREAM }}>
        <TopStrip dark />
        <div className={`mx-auto max-w-[1344px] px-4 sm:px-6 lg:px-12 ${band ? "pb-8" : "pb-10"}`}>
          <Identity p={p} binding={binding} total={total} edit={edit} />
          {!band && shelves}
        </div>
      </div>
      {band && (
        <>
          {band}
          <div style={{ background: NIGHT, color: CREAM }}>
            <div className="mx-auto flow-root max-w-[1344px] px-4 pb-10 sm:px-6 lg:px-12">{shelves}</div>
          </div>
        </>
      )}

      {/* ---------------- the library cards ---------------- */}
      <div className="mx-auto max-w-[1344px] px-4 pb-16 pt-10 sm:px-6 lg:px-12">
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          {p.apps !== null && apps.length > 0 && (
            <div className="flex flex-col gap-6">
              <LibraryCard title="Collection size" stripe={binding.plank}>
                <BindingCard binding={binding} total={total} pin={edit ? "YOU" : "HERE"} />
              </LibraryCard>
              <LibraryCard title="Collection sharing" stripe={TEAL}
                           control={edit && <VisPicker value={vis("apps")} onChange={(v) => setVis("apps", v)} label="Who sees your apps" />}>
                <AppsRecord apps={apps} edit={edit} vis={vis} setVis={setVis} friendsOnly={p.friends_only_apps ?? 0} />
              </LibraryCard>
            </div>
          )}
          <div className="flex flex-col gap-6">
            {trophies.length > 0 && p.apps !== null && (
              <LibraryCard title="Trophy log" stripe={MUSTARD}>
                <ul className="m-0 list-none p-0">
                  {trophies.map((t) => (
                    <li key={t.id} className="flex items-center gap-3 border-t py-2.5 first:border-t-0" style={{ borderColor: "#D9CFBC" }}>
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 font-shelf-display text-[14px] leading-none" style={{ background: t.bg, color: t.fg, borderColor: INK }}>{t.big}</span>
                      <span className="min-w-0"><span className="block text-[15px] font-bold">{t.label}</span><span className="block text-[13px]" style={{ color: SOFT }}>{t.detail}</span></span>
                    </li>
                  ))}
                </ul>
              </LibraryCard>
            )}
          </div>
        </div>
        {!edit && p.relationship === "friends" && p.match && (
          <div className="mt-6">
            <LibraryCard title={`You and ${name}`} stripe={MUSTARD}><TasteCard name={name} m={p.match} /></LibraryCard>
          </div>
        )}
        {edit && !edit.mine.length && (
          <HubLink to="/sources" className="shelf-focus mt-6 inline-flex h-12 items-center px-6 text-[16px] font-bold no-underline" style={{ background: INK, color: PAPER }}>
            + Add an app to fill your shelf
          </HubLink>
        )}
      </div>
    </>
  );
}

function TopStrip({ dark = false }: { dark?: boolean }) {
  return (
    <div style={{ background: dark ? "transparent" : NIGHT }}>
      <div className="mx-auto flex max-w-[1344px] items-center justify-between gap-4 px-4 py-5 sm:px-6 lg:px-12">
        <HubLink to="/" className="shelf-focus font-shelf-display text-[26px] uppercase leading-none tracking-[0.06em] no-underline" style={{ color: CREAM }}>My Media Shelf</HubLink>
        <MainNav />
      </div>
    </div>
  );
}

/** A private account you're not friends with: a stand-in shelf, blurred, with the lock over it. */
function LockedShelf({ name }: { name: string }) {
  const covers = ["#E07B2C", "#3E6E8E", "#2A4FA0", "#2E6B63", "#7A5C99", "#A8366B"];
  return (
    <section className="relative mt-10 overflow-hidden">
      <div aria-hidden className="pointer-events-none select-none opacity-85 blur-[14px]">
        <div className="flex items-end gap-3">
          {covers.map((c, i) => <span key={c} className={`w-[118px] shrink-0 ${i < 3 ? "aspect-[2/3]" : "aspect-square"}`} style={{ background: c }} />)}
        </div>
        <div className="h-3" style={{ background: "#6B3F22" }} />
        <div className="mt-8 flex gap-4">
          {["#E2A93B", "#2A4FA0", "#3F8F5F", "#B8322A", "#E07B2C"].map((c) => <span key={c} className="h-[70px] w-[70px] rounded-full" style={{ background: c }} />)}
        </div>
      </div>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center" style={{ background: "rgba(20,19,18,0.35)" }}>
        <span aria-hidden className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-[3px]" style={{ borderColor: CREAM, background: "rgba(20,19,18,0.6)" }}>
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke={CREAM} strokeWidth="2"><rect x="5" y="11" width="14" height="10" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
        </span>
        <h2 className="m-0 mt-4 font-shelf-display text-[48px] font-normal uppercase leading-none" style={{ color: CREAM }}>This account is private</h2>
        <p className="m-0 mt-2 text-[17px]" style={{ color: CREAM }}>Add {name} as a friend to see their shelf.</p>
      </div>
    </section>
  );
}

function Identity({ p, binding, total, edit }: { p: Profile; binding: ReturnType<typeof bindingOf>; total: number; edit?: Edit }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const photo = <Avatar p={p} />;
  return (
    <section className="mt-4 flex flex-wrap items-end gap-x-7 gap-y-5">
      {edit ? (
        <button type="button" onClick={() => fileRef.current?.click()} aria-label={p.avatar ? "Change your picture" : "Add a picture"} className="shelf-focus group relative rounded-full">
          {photo}
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-[#141312]/60 font-shelf-mono text-[12px] uppercase opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" style={{ color: CREAM }}>
            {p.avatar ? "Change" : "Add photo"}
          </span>
          <span aria-hidden className="absolute bottom-1 right-1 flex h-9 w-9 items-center justify-center rounded-full border-2 font-shelf-display text-[22px] leading-none" style={{ background: MUSTARD, borderColor: NIGHT, color: INK }}>+</span>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" className="hidden"
                 onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) edit.upload(f); }} />
        </button>
      ) : photo}
      <div className="min-w-0 flex-1">
        {edit ? (
          <input value={edit.d.display_name} maxLength={50} placeholder={p.username} aria-label="Display name"
                 onChange={(e) => edit.setD({ ...edit.d, display_name: e.target.value })}
                 className="shelf-focus w-full border-b-2 border-dashed border-transparent bg-transparent font-shelf-display uppercase leading-[0.9] outline-none placeholder:text-[#5C554B] hover:border-[#5C554B] focus:border-[#EDE7DC]"
                 style={{ fontSize: "clamp(48px, 7vw, 104px)", color: CREAM }} />
        ) : (
          <h1 className="m-0 break-words font-shelf-display font-normal uppercase leading-[0.9]" style={{ fontSize: "clamp(48px, 7vw, 104px)" }}>{p.display_name || p.username}</h1>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2 font-shelf-mono text-[13px] uppercase">
          <span style={{ color: MUTED }}>@{p.username}</span>
          {total > 0 && <span className="px-2 py-0.5" style={{ background: binding.plank, color: binding.fg }}>{binding.name} · {num(Math.round(total))} hrs</span>}
          {edit ? (
            <button type="button" role="switch" aria-checked={edit.d.account_private} aria-label="Private account"
                    onClick={() => edit.setD({ ...edit.d, account_private: !edit.d.account_private })}
                    className="shelf-focus flex items-center gap-2 uppercase">
              <span style={{ color: edit.d.account_private ? MUTED : CREAM }}>Public</span>
              <span aria-hidden className="relative h-[22px] w-[42px] rounded-full border-2 transition-colors"
                    style={{ borderColor: CREAM, background: edit.d.account_private ? MUSTARD : TEAL }}>
                <span className="absolute top-[2px] h-[14px] w-[14px] rounded-full transition-[left] duration-150"
                      style={{ background: CREAM, left: edit.d.account_private ? 22 : 2 }} />
              </span>
              <span style={{ color: edit.d.account_private ? CREAM : MUTED }}>Private</span>
            </button>
          ) : p.account_private && <span style={{ color: MUTED }}>· private account</span>}
          {p.relationship === "friends" && p.match && <span className="border px-2 py-0.5" style={{ borderColor: MUSTARD, color: MUSTARD }}>{p.match.percent}% taste match</span>}
          {p.friend_count != null && (
            p.is_owner
              ? <HubLink to="/friends" className="shelf-focus underline underline-offset-4" style={{ color: MUTED }}>· {p.friend_count} {p.friend_count === 1 ? "friend" : "friends"}</HubLink>
              : <span style={{ color: MUTED }}>· {p.friend_count} {p.friend_count === 1 ? "friend" : "friends"}{p.mutual_count ? ` · ${p.mutual_count} mutual` : ""}</span>
          )}
        </div>
        {edit ? (
          <textarea value={edit.d.bio} maxLength={280} rows={2} placeholder="Say something about what you watch, play and listen to…" aria-label="Bio"
                    onChange={(e) => edit.setD({ ...edit.d, bio: e.target.value })}
                    className="shelf-focus mt-3 block w-full max-w-2xl resize-none border-2 border-dashed border-transparent bg-transparent p-1 text-[18px] leading-snug outline-none placeholder:text-[#5C554B] hover:border-[#5C554B] focus:border-[#EDE7DC]"
                    style={{ color: "#C9C2B5" }} />
        ) : p.bio && <p className="m-0 mt-3 max-w-2xl whitespace-pre-line text-[18px] leading-snug" style={{ color: "#C9C2B5" }}>{p.bio}</p>}
      </div>
      {!edit && p.relationship && p.relationship !== "self" && <RelationButton username={p.username} relationship={p.relationship} dark />}
    </section>
  );
}

/** One shelf of the bookcase: things standing on a plank in the collection size's color, with a small label. */
function ShelfRow({ label, binding, control, wrap = false, children }: { label: string; binding: ReturnType<typeof bindingOf>; control?: React.ReactNode; wrap?: boolean; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 font-shelf-mono text-[12px] font-normal uppercase tracking-[0.08em]" style={{ color: MUTED }}>{label}</h2>
        {control}
      </div>
      <div className={`flex min-h-[60px] items-end gap-2.5 px-1 sm:gap-3 ${wrap ? "flex-wrap" : "no-scrollbar overflow-x-auto"}`}>{children}</div>
      <div className="h-3" style={{ background: binding.plank, boxShadow: `inset 0 -4px 0 ${binding.edge}` }} />
    </section>
  );
}

/** A favorite standing face-out with its real cover: posters for shows, movies and games, square art for
 *  albums, songs, artists and channels. On your own shelf, click it to pick another or take it off. */
function Cover({ f, sources, onRemove, onChange }: { f: Favorite; sources?: string[]; onRemove?: () => void; onChange?: (v: Favorite) => void }) {
  const c = shelfColors([f.platform])[f.platform];
  const square = !!f.kind && KIND_INFO[f.kind as Kind]?.square;
  const round = f.kind === "channel";      // YouTube profile pictures are circles
  const [open, setOpen] = useState(false);
  const art = (
    <div className={`${square ? "aspect-square" : "aspect-[2/3]"} ${round ? "rounded-full" : ""} w-full overflow-hidden border-2`} style={{ borderColor: CREAM, background: c.bg }}>
      {f.image ? <img src={f.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        : <span className="flex h-full items-center justify-center p-2 text-center font-shelf-display text-[22px] uppercase leading-none" style={{ color: c.fg }}>{f.title}</span>}
    </div>
  );
  return (
    <>
    <figure className="group relative m-0 w-[118px] shrink-0 sm:w-[132px]" title={f.subtitle ? `${f.title} · ${f.subtitle}` : f.title}>
      {onChange ? (
        <button type="button" onClick={() => setOpen(true)} aria-label={`Change your favorite ${f.kind ? KIND_INFO[f.kind as Kind].one : ""} (${f.title})`} className="shelf-focus block w-full">{art}</button>
      ) : art}
      {f.kind && <span className="absolute left-1 top-1 px-1.5 py-0.5 font-shelf-mono text-[9px] uppercase leading-none" style={{ background: KIND_INFO[f.kind as Kind].color.bg, color: KIND_INFO[f.kind as Kind].color.fg }}>{KIND_INFO[f.kind as Kind].one}</span>}
      <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-1 bg-[#141312]/90 px-2 py-1 font-shelf-mono text-[10px] uppercase leading-tight opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100" style={{ color: CREAM }}>
        {f.title}
      </figcaption>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Take ${f.title} off the shelf`}
                className="shelf-focus absolute right-1 top-1 h-7 w-7 rounded-full border-2 font-shelf-display text-[18px] leading-none sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                style={{ borderColor: INK, background: CREAM, color: INK }}>×</button>
      )}
    </figure>
    {open && onChange && f.kind && sources && <PickModal kind={f.kind as Kind} sources={sources} onPick={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A panel over the page (fixed to the window, so the sideways-scrolling shelves can't clip it).
 *  Escape or a click outside closes it. */
function Modal({ title, onClose, children, tall = false }: { title: string; onClose: () => void; children: React.ReactNode; tall?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#141312]/70 p-4 sm:items-center" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title}
           className={`flex w-full max-w-[440px] flex-col border-2 p-4 shadow-[8px_8px_0_#E2A93B] ${tall ? "h-[min(560px,85vh)]" : "max-h-[85vh]"}`}
           style={{ background: PAPER, borderColor: INK, color: INK }}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-shelf-display text-[26px] uppercase leading-none">{title}</span>
          <button type="button" onClick={onClose} aria-label="Close" className="shelf-focus font-shelf-display text-[28px] leading-none">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface Candidate extends Favorite { kind: Kind }
const PAGE = 40;
const SEARCH_ALL = 1000;         // the server's most per request

/** "Rocket League®" -> "Rocket League": store trademark symbols aren't part of the name. */
const cleanTitle = (t: string) => t.replace(/[™®©]/g, "").replace(/\s{2,}/g, " ").trim();

/** An empty slot on your own shelf: "+ Favorite game", in that kind's color. */
function AddFavorite({ kind, sources, onPick }: { kind: Kind; sources: string[]; onPick: (f: Favorite) => void }) {
  const [open, setOpen] = useState(false);
  const info = KIND_INFO[kind];
  return (
    <div className="relative shrink-0">
      <button type="button" onClick={() => setOpen(true)}
              className={`shelf-focus flex ${info.square ? "aspect-square" : "aspect-[2/3]"} ${kind === "channel" ? "rounded-full" : ""} w-[118px] flex-col items-center justify-center gap-2 border-[3px] border-dashed px-2 sm:w-[132px]`}
              style={{ borderColor: info.color.bg === CREAM ? MUTED : info.color.bg, color: CREAM }}>
        <span className="flex h-11 w-11 items-center justify-center rounded-full font-shelf-display text-[30px] leading-none" style={{ background: info.color.bg, color: info.color.fg }}>+</span>
        <span className="text-center font-shelf-mono text-[11px] uppercase leading-tight">Favorite {info.one}</span>
      </button>
      {open && <PickModal kind={kind} sources={sources} onPick={(f) => { onPick(f); setOpen(false); }} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Pick your favorite of one kind from every app that has it: one list, each title once (channels most watched first, the rest A to Z),
 *  40 at a time (40 more at the bottom); search covers everything. */
function PickModal({ kind, sources, onPick, onClose }: { kind: Kind; sources: string[]; onPick: (f: Favorite) => void; onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const [pages, setPages] = useState(1);
  const searching = filter.trim().length > 0;
  const info = KIND_INFO[kind];
  const q = useQuery<Candidate[]>({
    queryKey: ["fav-candidates", kind, sources.join(",")],
    queryFn: async () => {
      const lists = await Promise.all(sources.map(async (id) => {
        const res = await getJson<TopResponse>(`/api/${info.path}?platform=${id}&range=all&limit=${SEARCH_ALL}`);
        // channels: skip ones you only ever watched Shorts from
        const items = kind === "channel" ? res.items.filter((i) => !(i.count > 0 && (i.shorts ?? 0) >= i.count)) : res.items;
        return items.map((i) => {
          const extra = i as unknown as Record<string, string | null | undefined>;
          const byline = kind === "song" || kind === "album" ? extra.artist ?? i.channel ?? null : null;
          return { kind, title: cleanTitle(i.title ?? ""), subtitle: byline, image: i.avatar_url ?? i.thumb ?? extra.cover ?? null, platform: id, time_s: i.time_s };
        });
      }));
      const seen = new Set<string>();
      const ranked = lists.flat().sort((a, b) => b.time_s - a.time_s).filter((x) => {     // the most-played copy of a title wins
        const key = x.title.toLowerCase().replace(/[^a-z0-9]+/g, "");
        if (!x.title || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map(({ time_s: _t, ...c }) => c);
      // channels: most watched first (easier to find); everything else A to Z
      return kind === "channel" ? ranked : ranked.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }));
    },
  });
  const needle = filter.trim().toLowerCase();
  const matches = (q.data ?? []).filter((x) => `${x.title} ${x.subtitle ?? ""}`.toLowerCase().includes(needle));   // songs and albums: by artist too
  const shown = searching ? matches : matches.slice(0, PAGE * pages);
  const more = !searching && matches.length > shown.length;
  const asked = useRef(false);
  useEffect(() => { asked.current = false; }, [pages]);
  const onScroll = (e: React.UIEvent<HTMLUListElement>) => {
    const el = e.currentTarget;
    if (more && !asked.current && el.scrollTop + el.clientHeight >= el.scrollHeight - 80) {
      asked.current = true;
      setPages((n) => n + 1);
    }
  };
  return (
    <Modal title={`Favorite ${info.one}`} onClose={onClose} tall>
      <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={(kind === "song" || kind === "album") ? "Search by title or artist…" : "Search everything you've played…"} aria-label="Search"
             className="shelf-focus mt-3 h-10 w-full border-2 px-3 text-[15px] outline-none" style={{ borderColor: INK, background: CARD }} />
      <ul onScroll={onScroll} className="m-0 mt-2 min-h-0 flex-1 list-none overflow-auto p-0">
        {q.isLoading && <li className="py-2 text-[14px]">Loading…</li>}
        {!q.isLoading && searching && !shown.length && <li className="py-2 text-[14px]" style={{ color: SOFT }}>Nothing you've played matches that.</li>}
        {shown.map((x, i) => (
          <li key={`${x.title}-${i}`}>
            <button type="button" onClick={() => onPick(x)} className="shelf-focus flex w-full items-center gap-3 px-1 py-1.5 text-left hover:bg-[#EDE3D0]">
              {x.image ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" className={`${info.square ? "h-10 w-10" : "h-12 w-9"} ${kind === "channel" ? "rounded-full" : ""} shrink-0 object-cover`} />
                : <span className={`${info.square ? "h-10 w-10" : "h-12 w-9"} ${kind === "channel" ? "rounded-full" : ""} shrink-0`} style={{ background: "#E3D8C2" }} />}
              <span className="min-w-0"><span className="block truncate text-[15px] font-bold">{x.title}</span>{x.subtitle && <span className="block truncate text-[13px]" style={{ color: SOFT }}>{x.subtitle}</span>}</span>
            </button>
          </li>
        ))}
        {more && (
          <li className="py-3 text-center font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>
            <button type="button" onClick={() => setPages((n) => n + 1)} className="shelf-focus underline underline-offset-4">Load 40 more</button>
          </li>
        )}
      </ul>
    </Modal>
  );
}

function Medal({ t }: { t: Trophy }) {
  return (
    <figure className="m-0 flex w-[84px] shrink-0 flex-col items-center gap-1.5 pb-2" title={t.detail}>
      <span className="flex h-[70px] w-[70px] flex-col items-center justify-center rounded-full border-[3px] leading-none shadow-[0_4px_0_rgba(0,0,0,.35)]"
            style={{ background: t.bg, color: t.fg, borderColor: CREAM }}>
        <span className="font-shelf-display text-[24px]">{t.big}</span>
        {t.unit && <span className="mt-0.5 font-shelf-mono text-[9px] uppercase">{t.unit}</span>}
      </span>
      <figcaption className="text-center font-shelf-mono text-[10px] uppercase leading-tight" style={{ color: CREAM }}>{t.label}</figcaption>
    </figure>
  );
}

function LibraryCard({ title, stripe, control, children }: { title: string; stripe: string; control?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-2" style={{ borderColor: INK, background: CARD }}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 px-5 py-3" style={{ borderColor: INK, background: stripe }}>
        <h2 className="m-0 font-shelf-display text-[28px] font-normal uppercase leading-none" style={{ color: stripe === MUSTARD || stripe === "#CFC3AE" || stripe === "#C9A227" ? INK : "#fff" }}>{title}</h2>
        {control}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

/** Your apps as rows on a library card: name, number, since when; a date stamp for the first year. */
function AppsRecord({ apps, edit, vis, setVis, friendsOnly = 0 }: { apps: ProfileApp[]; edit?: Edit; vis: (k: string) => Vis; setVis: (k: string, v: Vis) => void; friendsOnly?: number }) {
  const colors = shelfColors(apps.map((a) => a.id));
  const sorted = [...apps].sort((a, b) => (b.hours ?? -1) - (a.hours ?? -1));
  return (
    <ul className="m-0 list-none p-0">
      {sorted.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t py-3 first:border-t-0" style={{ borderColor: "#D9CFBC" }}>
          <span className="h-9 w-3 shrink-0" style={{ background: colors[a.id].bg }} />
          <span className="min-w-[120px] flex-1 font-shelf-display text-[24px] uppercase leading-none">{a.name}</span>
          <span className="font-shelf-mono text-[14px]">{hoursText(a)}</span>
          {a.since && (
            <span className="-rotate-3 border-2 px-1.5 py-0.5 font-shelf-mono text-[11px] uppercase" style={{ borderColor: RED, color: RED }}>Since {a.since.slice(0, 4)}</span>
          )}
          {edit && <div className="basis-full sm:basis-auto"><VisPicker value={vis(`app:${a.id}`)} onChange={(v) => setVis(`app:${a.id}`, v)} label={`Who sees ${a.name}`} small /></div>}
        </li>
      ))}
      {friendsOnly > 0 && (
        <li className="flex items-center gap-3 border-t py-3 text-[15px]" style={{ borderColor: "#D9CFBC", color: SOFT }}>
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={SOFT} strokeWidth="2.2"><rect x="5" y="11" width="14" height="10" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          {friendsOnly} more {friendsOnly === 1 ? "app" : "apps"} shared with friends only
        </li>
      )}
    </ul>
  );
}

/* The road through the collection sizes: along the top, round a bend, back across the middle, round
   another bend, and out along the bottom. */
const ROAD = { left: 84, right: 316, inL: 84, end: 316, top: 62, r: 52 };   // both ends the same distance from the sides
const ROW = (n: number) => ROAD.top + 2 * ROAD.r * n;
const ROAD_SEGS = [
  { kind: "line" as const, from: ROAD.left, to: ROAD.right, y: ROW(0) },
  { kind: "arc" as const, cx: ROAD.right, cy: ROW(0) + ROAD.r, side: 1 },
  { kind: "line" as const, from: ROAD.right, to: ROAD.inL, y: ROW(1) },
  { kind: "arc" as const, cx: ROAD.inL, cy: ROW(1) + ROAD.r, side: -1 },
  { kind: "line" as const, from: ROAD.inL, to: ROAD.end, y: ROW(2) },
];
const segLen = (g: (typeof ROAD_SEGS)[number]) => (g.kind === "line" ? Math.abs(g.to - g.from) : Math.PI * ROAD.r);
const ROAD_LEN = ROAD_SEGS.reduce((t, g) => t + segLen(g), 0);
const ROAD_D = `M ${ROAD.left} ${ROW(0)} H ${ROAD.right} A ${ROAD.r} ${ROAD.r} 0 0 1 ${ROAD.right} ${ROW(1)} H ${ROAD.inL} A ${ROAD.r} ${ROAD.r} 0 0 0 ${ROAD.inL} ${ROW(2)} H ${ROAD.end}`;
function roadPoint(d: number): { x: number; y: number; seg: number } {
  let left = Math.max(0, Math.min(d, ROAD_LEN));
  for (let i = 0; i < ROAD_SEGS.length; i++) {
    const g = ROAD_SEGS[i];
    const len = segLen(g);
    if (left <= len || i === ROAD_SEGS.length - 1) {
      if (g.kind === "line") return { x: g.from + Math.sign(g.to - g.from) * left, y: g.y, seg: i };
      const t = left / ROAD.r;                                // angle round the bend, from its top
      return { x: g.cx + g.side * ROAD.r * Math.sin(t), y: g.cy - ROAD.r * Math.cos(t), seg: i };
    }
    left -= len;
  }
  return { x: ROAD.end, y: ROW(2), seg: ROAD_SEGS.length - 1 };
}
/** Where each size sits along the road: two on the top stretch, one on each bend, one mid-road, two on the bottom. */
const SEG_START = ROAD_SEGS.map((_, i) => ROAD_SEGS.slice(0, i).reduce((t, g) => t + segLen(g), 0));
const STOP_AT = [
  0,
  SEG_START[0] + segLen(ROAD_SEGS[0]) / 2,
  SEG_START[1] + segLen(ROAD_SEGS[1]) / 2,
  SEG_START[2] + segLen(ROAD_SEGS[2]) / 2,
  SEG_START[3] + segLen(ROAD_SEGS[3]) / 2,
  SEG_START[4] + segLen(ROAD_SEGS[4]) / 2,
  ROAD_LEN,
];

/** Collection size as a road trip: each size is a stop along a winding road, the stretch you've covered
 *  is inked in, and a pin shows how far you are toward the next stop. */
function BindingCard({ binding, total, pin }: { binding: ReturnType<typeof bindingOf>; total: number; pin: string }) {
  const next = binding.next;
  const i = BINDINGS.findIndex((b) => b.name === binding.name);
  const frac = next ? Math.min(1, Math.max(0, (total - binding.from) / (next.from - binding.from))) : 0;
  const at = next ? STOP_AT[i] + frac * (STOP_AT[i + 1] - STOP_AT[i]) : ROAD_LEN;
  const you = roadPoint(at);
  // labels: above the top stretch, inside each bend, below the middle and bottom stretches
  const label = (j: number) => {
    const pt = roadPoint(STOP_AT[j]);
    const g = ROAD_SEGS[pt.seg];
    if (g.kind === "arc") return { x: pt.x - g.side * 26, y: pt.y - 4, anchor: g.side > 0 ? "end" as const : "start" as const };
    return pt.seg === 0 ? { x: pt.x, y: pt.y - 40, anchor: "middle" as const } : { x: pt.x, y: pt.y + 40, anchor: "middle" as const };
  };
  return (
    <>
      <p className="m-0 font-shelf-display text-[44px] uppercase leading-none">{binding.name}</p>
      <p className="m-0 mt-1 text-[15px]" style={{ color: SOFT }}>{num(Math.round(total))} hours across every app</p>
      <svg viewBox={`0 0 400 ${ROW(2) + 62}`} className="mx-auto mt-3 block h-auto w-full max-w-[500px]" role="img"
           aria-label={`${binding.name}: ${BINDINGS.map((b) => `${b.name} at ${b.from ? `${num(b.from)} hours` : "the start"}`).join(", ")}`}>
        {/* the road, the dashes still ahead, and the stretch you've covered */}
        <path d={ROAD_D} fill="none" stroke="#E6DAC3" strokeWidth={18} strokeLinecap="round" />
        <path d={ROAD_D} fill="none" stroke={INK} strokeWidth={2} strokeDasharray="6 7" />
        <path d={ROAD_D} fill="none" stroke={INK} strokeWidth={8} strokeLinecap="round" pathLength={ROAD_LEN}
              strokeDasharray={`${at} ${ROAD_LEN}`} />
        {BINDINGS.map((b, j) => {
          const pt = roadPoint(STOP_AT[j]);
          const reached = total >= b.from;
          const l = label(j);
          return (
            <g key={b.name}>
              <circle cx={pt.x} cy={pt.y} r={15} fill={reached ? b.plank : PAPER} stroke={INK} strokeWidth={3} />
              {reached && <path d={`M ${pt.x - 6} ${pt.y} l 4 4.5 l 8 -9`} fill="none" stroke={b.fg} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />}
              <text x={l.x} y={l.y} textAnchor={l.anchor} className="font-shelf-display" fontSize={22} fill={reached ? INK : SOFT}>{b.name.toUpperCase()}</text>
              <text x={l.x} y={l.y + 14} textAnchor={l.anchor} className="font-shelf-mono" fontSize={10.5} fill={SOFT}>{b.from ? `${num(b.from)}+ HRS` : "START"}</text>
            </g>
          );
        })}
        {/* you are here: a pin standing on the road */}
        <g transform={`translate(${you.x} ${you.y})`}>
          <path d={`M 0 ${next ? -6 : -15} L -6 -18 L 6 -18 Z`} fill={INK} />
          <rect x={-19} y={-36} width={38} height={19} fill={INK} />
          <text x={0} y={-22.5} textAnchor="middle" className="font-shelf-mono" fontSize={11} fill={CREAM}>{pin}</text>
          {next && <circle r={5} fill={CREAM} stroke={INK} strokeWidth={2.5} />}
        </g>
      </svg>
      <p className="m-0 mt-4 font-shelf-mono text-[12px] uppercase">
        {next ? `${num(Math.ceil(next.from - total))} hrs to ${next.name}` : "The biggest collection there is."}
      </p>
    </>
  );
}

function VisPicker({ value, onChange, label, dark = false, small = false }: { value: Vis; onChange: (v: Vis) => void; label: string; dark?: boolean; small?: boolean }) {
  const fg = dark ? CREAM : INK;
  const bgOn = dark ? CREAM : INK;
  const fgOn = dark ? INK : PAPER;
  return (
    <div role="radiogroup" aria-label={label} className="flex border-2" style={{ borderColor: fg }}>
      {(Object.keys(VIS_LABEL) as Vis[]).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
                className={`shelf-focus font-shelf-mono uppercase ${small ? "h-7 px-2 text-[10px]" : "h-8 px-3 text-[11px]"}`}
                style={{ background: value === v ? bgOn : "transparent", color: value === v ? fgOn : fg }}>
          {VIS_LABEL[v]}
        </button>
      ))}
    </div>
  );
}

/** Profile or platform: /@ada is a person, /netflix is an app. */
export function isProfilePath(segment: string | undefined): segment is string {
  return !!segment && segment.startsWith("@") && segment.length > 1;
}

/** The menu under your username in the top bar: your profile, account settings, log out. */
export function UserMenu() {
  const me = useMe();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const u = me.data?.user;
  if (!u) return <HubLink to="/login" className="shelf-focus text-[#EDE7DC] underline underline-offset-4">Log in</HubLink>;
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu"
              className="shelf-focus text-[#EDE7DC] underline underline-offset-4">@{u.username} ▾</button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 min-w-[180px] border-2 py-1" style={{ background: PAPER, borderColor: MUSTARD, color: INK }}>
          <HubLink role="menuitem" to={`/@${u.username}`} className="shelf-focus block px-4 py-2.5 text-[15px] font-bold no-underline hover:bg-[#EDE3D0]" style={{ color: INK }}>Your profile</HubLink>
          <HubLink role="menuitem" to="/account" className="shelf-focus block px-4 py-2.5 text-[15px] font-bold no-underline hover:bg-[#EDE3D0]" style={{ color: INK }}>Account</HubLink>
          <button role="menuitem" type="button" className="shelf-focus block w-full px-4 py-2.5 text-left text-[15px] font-bold hover:bg-[#EDE3D0]"
                  onClick={async () => { await sendJson("POST", "/api/account/logout"); setOpen(false); qc.invalidateQueries({ queryKey: ["me"] }); }}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
