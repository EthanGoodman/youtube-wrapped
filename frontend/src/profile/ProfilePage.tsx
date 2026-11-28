/* A person's profile at /@username, drawn as their bookcase:
   - the top shelf: three app books plus up to eight favorites standing face-out with their real covers
   - the year shelf: one spine per year, as thick as that year's hours
   - the trophy shelf: medals counted from exact lifetime totals (nothing estimated, nothing invented)
   The collection's size (Shelf, Bookcase, Library, Archive) follows lifetime hours. Below it, cream library cards.
   The server decides what each viewer may see; the page only shows what it's sent. Your own profile is the
   editor: change things where they are and save from the bar at the bottom. */
import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, PlatformSummary, TopResponse, appToken, csrfToken, getJson, sendJson, usePlatforms } from "../api";
import { compact, num } from "../format";
import { HubLink } from "../platform";
import { shelfColors } from "../themes";
import { useMe } from "../account/AccountPages";

const INK = "#1A1714";
const NIGHT = "#141312";
const CREAM = "#EDE7DC";
const PAPER = "#F4EEE3";
const CARD = "#FBF6EC";
const SOFT = "#5C5348";
const MUTED = "#A39B8D";
const MUSTARD = "#E2A93B";
const RED = "#B8322A";
const TEAL = "#2E6B63";

type Vis = "public" | "friends" | "private";
type Kind = "show" | "movie" | "game" | "song" | "album" | "artist" | "channel";
interface Favorite { kind?: Kind | null; title: string; subtitle: string | null; image: string | null; platform: string }
interface ProfileApp { id: string; name: string; family: string; hours: number | null; count: number | null; unit: string | null; since: string | null }
interface YearRow { year: number; hours: number; by_app: Record<string, number> }
interface Profile {
  username: string; display_name: string | null; bio: string | null; avatar: string | null; account_private: boolean;
  is_owner: boolean; banner: ProfileApp[]; favorites: Favorite[] | null; apps: ProfileApp[] | null; years: YearRow[] | null;
  visibility?: Record<string, Vis>; banner_apps?: string[];
}

/** Where favorites come from: each kind, the apps that have them, and which top list to read. */
const SOURCES: { kind: Kind; label: string; platforms: string[]; path: string }[] = [
  { kind: "show", label: "Shows", platforms: ["netflix", "crunchyroll", "prime_video"], path: "top/channels" },
  { kind: "movie", label: "Movies", platforms: ["netflix", "prime_video"], path: "top/movies" },
  { kind: "game", label: "Games", platforms: ["steam", "playstation", "epic"], path: "top/channels" },
  { kind: "album", label: "Albums", platforms: ["spotify"], path: "top/albums" },
  { kind: "song", label: "Songs", platforms: ["spotify"], path: "top/videos" },
  { kind: "artist", label: "Artists", platforms: ["spotify"], path: "top/channels" },
  { kind: "channel", label: "Channels", platforms: ["youtube"], path: "top/channels" },
];
const VIS_LABEL: Record<Vis, string> = { public: "Everyone", friends: "Friends", private: "Only me" };
const TOP_SHELF_MAX = 8;

/** How big your collection is, from lifetime hours: exact thresholds, so it only ever says what's true. */
const BINDINGS = [
  { name: "Shelf", from: 0, plank: "#CFC3AE", edge: "#A89C86" },
  { name: "Bookcase", from: 100, plank: "#8C2F2B", edge: "#5E1C19" },
  { name: "Library", from: 1000, plank: "#6B3F22", edge: "#3E2312" },
  { name: "Archive", from: 10000, plank: "#C9A227", edge: "#8E6F12" },
];
const bindingOf = (hours: number) => {
  const i = BINDINGS.reduce((acc, b, j) => (hours >= b.from ? j : acc), 0);
  return { ...BINDINGS[i], next: BINDINGS[i + 1] ?? null };
};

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
const draftOf = (p: Profile): Draft => ({
  display_name: p.display_name ?? "", bio: p.bio ?? "", account_private: p.account_private, banner_apps: p.banner_apps ?? [],
  favorites: [...(p.favorites ?? [])], visibility: { favorites: "public", apps: "public", years: "public", ...(p.visibility ?? {}) },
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

  async function upload(file: File) {
    setNote(null);
    const res = await fetch("/api/profile/avatar", {
      method: "POST", body: file,
      headers: { "X-Wrapped-Token": appToken, "X-CSRF-Token": csrfToken(), "Content-Type": "application/octet-stream" },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setNote({ text: body.detail ?? "That picture didn't work.", error: true });
    else { setAvatar(body.avatar); qc.invalidateQueries({ queryKey: ["profile"] }); }
  }

  const view: Profile = {
    ...p, avatar, display_name: d.display_name || null, bio: d.bio || null, account_private: d.account_private,
    banner: d.banner_apps.map((id) => apps.find((a) => a.id === id)).filter((a): a is ProfileApp => !!a),
    favorites: d.favorites, apps, years,
  };
  return (
    <div className={barShown ? "pb-24" : ""}>
      <Shelf p={view} edit={{ d, setD, mine, apps, upload }} />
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
  d: Draft; setD: (d: Draft) => void; mine: PlatformSummary[]; apps: ProfileApp[]; upload: (f: File) => void;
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
  const showTop = p.banner.length > 0 || (p.favorites?.length ?? 0) > 0 || !!edit;

  return (
    <>
      {/* ---------------- the bookcase ---------------- */}
      <div style={{ background: NIGHT, color: CREAM }}>
        <TopStrip dark />
        <div className="mx-auto max-w-[1344px] px-4 pb-10 sm:px-6 lg:px-12">
          <Identity p={p} binding={binding} total={total} edit={edit} />

          {hiddenAll && (
            <p className="mt-10 inline-block border-2 px-5 py-4 text-[17px]" style={{ borderColor: MUSTARD, color: CREAM }}>
              {p.account_private ? "This account is private." : "Nothing on this shelf is shared with you yet."}
            </p>
          )}

          {showTop && p.favorites !== null && (
            <ShelfRow label="Top shelf" binding={binding} control={edit && <VisPicker dark value={vis("favorites")} onChange={(v) => setVis("favorites", v)} label="Who sees your top shelf" />}>
              {p.banner.map((a) => <AppBook key={a.id} a={a} />)}
              {(p.favorites ?? []).map((f, i) => (
                <Cover key={`${f.title}-${i}`} f={f}
                       onRemove={edit ? () => edit.setD({ ...edit.d, favorites: edit.d.favorites.filter((_, j) => j !== i) }) : undefined}
                       onMove={edit ? (dir) => {
                         const list = [...edit.d.favorites];
                         const j = i + dir;
                         if (j < 0 || j >= list.length) return;
                         [list[i], list[j]] = [list[j], list[i]];
                         edit.setD({ ...edit.d, favorites: list });
                       } : undefined} />
              ))}
              {edit && edit.d.favorites.length < TOP_SHELF_MAX && (
                <AddFavorite platforms={edit.mine} onPick={(f) => edit.setD({ ...edit.d, favorites: [...edit.d.favorites, f] })} />
              )}
              {edit && <BannerChooser edit={edit} />}
            </ShelfRow>
          )}

          {p.years && p.years.length > 0 && (
            <ShelfRow label="The years" binding={binding} control={edit && <VisPicker dark value={vis("years")} onChange={(v) => setVis("years", v)} label="Who sees your years" />}>
              <YearSpines years={p.years} apps={apps} />
            </ShelfRow>
          )}

          {p.apps !== null && trophies.length > 0 && (
            <ShelfRow label="Trophies" binding={binding}>
              {trophies.map((t) => <Medal key={t.id} t={t} />)}
            </ShelfRow>
          )}
        </div>
      </div>

      {/* ---------------- the library cards ---------------- */}
      <div className="mx-auto max-w-[1344px] px-4 pb-16 pt-10 sm:px-6 lg:px-12">
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          {p.apps !== null && apps.length > 0 && (
            <LibraryCard title="Borrowing record" stripe={TEAL}
                         control={edit && <VisPicker value={vis("apps")} onChange={(v) => setVis("apps", v)} label="Who sees your apps" />}>
              <AppsRecord apps={apps} edit={edit} vis={vis} setVis={setVis} />
            </LibraryCard>
          )}
          <div className="flex flex-col gap-6">
            {p.apps !== null && apps.length > 0 && (
              <LibraryCard title="Collection size" stripe={binding.plank}>
                <BindingCard binding={binding} total={total} />
              </LibraryCard>
            )}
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
        <HubLink to="/" className="shelf-focus text-[15px] font-medium underline underline-offset-4" style={{ color: CREAM }}>Back to the shelf</HubLink>
      </div>
    </div>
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
          {total > 0 && <span className="px-2 py-0.5" style={{ background: binding.plank, color: binding.name === "Shelf" || binding.name === "Archive" ? INK : CREAM }}>{binding.name} · {num(Math.round(total))} hrs</span>}
          {edit ? (
            <label className="shelf-focus cursor-pointer px-2 py-0.5" style={{ background: edit.d.account_private ? CREAM : TEAL, color: edit.d.account_private ? INK : CREAM }}>
              <input type="checkbox" className="sr-only" checked={edit.d.account_private} onChange={(e) => edit.setD({ ...edit.d, account_private: e.target.checked })} />
              {edit.d.account_private ? "Private account" : "Public account"}
            </label>
          ) : p.account_private && <span style={{ color: MUTED }}>· private account</span>}
        </div>
        {edit ? (
          <textarea value={edit.d.bio} maxLength={280} rows={2} placeholder="Say something about what you watch, play and listen to…" aria-label="Bio"
                    onChange={(e) => edit.setD({ ...edit.d, bio: e.target.value })}
                    className="shelf-focus mt-3 block w-full max-w-2xl resize-none border-2 border-dashed border-transparent bg-transparent p-1 text-[18px] leading-snug outline-none placeholder:text-[#5C554B] hover:border-[#5C554B] focus:border-[#EDE7DC]"
                    style={{ color: "#C9C2B5" }} />
        ) : p.bio && <p className="m-0 mt-3 max-w-2xl whitespace-pre-line text-[18px] leading-snug" style={{ color: "#C9C2B5" }}>{p.bio}</p>}
      </div>
    </section>
  );
}

function Avatar({ p, size = 132 }: { p: Pick<Profile, "avatar" | "username" | "display_name">; size?: number }) {
  return p.avatar ? (
    <img src={p.avatar} alt="" className="block shrink-0 rounded-full border-[3px] object-cover" style={{ width: size, height: size, borderColor: MUSTARD, background: CARD }} />
  ) : (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full border-[3px] font-shelf-display uppercase"
          style={{ width: size, height: size, borderColor: CREAM, background: MUSTARD, color: INK, fontSize: size * 0.45 }}>
      {(p.display_name || p.username).charAt(0)}
    </span>
  );
}

/** One shelf of the bookcase: things standing on a plank in the collection size's color, with a small label. */
function ShelfRow({ label, binding, control, children }: { label: string; binding: ReturnType<typeof bindingOf>; control?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 font-shelf-mono text-[12px] font-normal uppercase tracking-[0.08em]" style={{ color: MUTED }}>{label}</h2>
        {control}
      </div>
      <div className="no-scrollbar flex min-h-[60px] items-end gap-2.5 overflow-x-auto px-1 sm:gap-3">{children}</div>
      <div className="h-3" style={{ background: binding.plank, boxShadow: `inset 0 -4px 0 ${binding.edge}` }} />
    </section>
  );
}

function AppBook({ a }: { a: ProfileApp }) {
  const c = shelfColors([a.id])[a.id];
  return (
    <div className="flex h-[210px] w-[66px] shrink-0 flex-col items-center justify-between py-3 sm:w-[78px]" style={{ background: c.bg, color: c.fg }} title={`${a.name}: ${hoursText(a)}`}>
      {/* the number, then what it counts: hours, or likes for a social app */}
      <span className="flex flex-col items-center text-center leading-none">
        <span className="font-shelf-display text-[17px]">{a.hours != null ? num(Math.round(a.hours)) : compact(a.count ?? 0)}</span>
        <span className="mt-0.5 font-shelf-mono text-[10px] uppercase">{a.hours != null ? "hrs" : a.unit ?? ""}</span>
      </span>
      <span className="shelf-vertical font-shelf-display text-[34px] uppercase leading-none">{a.name}</span>
    </div>
  );
}

/** A favorite standing face-out, its real cover art; on your own shelf it can be moved or taken off. */
function Cover({ f, onRemove, onMove }: { f: Favorite; onRemove?: () => void; onMove?: (dir: -1 | 1) => void }) {
  const c = shelfColors([f.platform])[f.platform];
  return (
    <figure className="group relative m-0 w-[118px] shrink-0 sm:w-[132px]" title={f.subtitle ? `${f.title} · ${f.subtitle}` : f.title}>
      <div className="aspect-[2/3] w-full overflow-hidden border-2" style={{ borderColor: CREAM, background: c.bg }}>
        {f.image ? <img src={f.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
          : <span className="flex h-full items-center justify-center p-2 text-center font-shelf-display text-[22px] uppercase leading-none" style={{ color: c.fg }}>{f.title}</span>}
      </div>
      <figcaption className="absolute inset-x-0 bottom-0 translate-y-1 bg-[#141312]/90 px-2 py-1 font-shelf-mono text-[10px] uppercase leading-tight opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100" style={{ color: CREAM }}>
        {f.title}
      </figcaption>
      {onRemove && (
        <div className="absolute inset-x-1 top-1 flex justify-between opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
          <span className="flex gap-1">
            <button type="button" onClick={() => onMove?.(-1)} aria-label={`Move ${f.title} left`} className="shelf-focus h-7 w-7 border-2 bg-[#141312] text-[13px] leading-none" style={{ borderColor: CREAM, color: CREAM }}>‹</button>
            <button type="button" onClick={() => onMove?.(1)} aria-label={`Move ${f.title} right`} className="shelf-focus h-7 w-7 border-2 bg-[#141312] text-[13px] leading-none" style={{ borderColor: CREAM, color: CREAM }}>›</button>
          </span>
          <button type="button" onClick={onRemove} aria-label={`Take ${f.title} off the shelf`} className="shelf-focus h-7 w-7 rounded-full border-2 font-shelf-display text-[18px] leading-none" style={{ borderColor: INK, background: CREAM, color: INK }}>×</button>
        </div>
      )}
    </figure>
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

function AddFavorite({ platforms, onPick }: { platforms: PlatformSummary[]; onPick: (f: Favorite) => void }) {
  const [open, setOpen] = useState(false);
  const kinds = SOURCES.filter((s) => platforms.some((x) => s.platforms.includes(x.id)));
  const [kind, setKind] = useState<Kind | null>(null);
  const active = kinds.find((k) => k.kind === kind) ?? kinds[0];
  const [filter, setFilter] = useState("");
  // games: one list across every store (All games already matched them), so a game shows up once
  const all = usePlatforms().data ?? [];
  const combined = all.find((x) => x.id === "allgames" && x.has_data);
  const sources = !active ? [] : active.kind === "game" && combined ? [combined] : platforms.filter((x) => active.platforms.includes(x.id));
  // browsing: 40 at a time, 40 more each time you reach the bottom. Searching: everything you've played.
  const [pages, setPages] = useState(1);
  const searching = filter.trim().length > 0;
  const want = searching ? SEARCH_ALL : PAGE * pages;
  useEffect(() => { setPages(1); }, [active?.kind]);
  const q = useQuery<{ items: Candidate[]; more: boolean }>({
    queryKey: ["fav-candidates", active?.kind, sources.map((s) => s.id).join(","), want],
    enabled: open && sources.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let more = false;
      const lists = await Promise.all(sources.map(async (s) => {
        const r = await getJson<TopResponse>(`/api/${active!.path}?platform=${s.id}&range=all&limit=${want}`);
        if (r.items.length >= want) more = true;              // this app has more past what we asked for
        return r.items.map((i) => {
          const extra = i as unknown as Record<string, string | null | undefined>;
          // only songs and albums need a second line (the artist); a show or game is just itself
          const byline = active!.kind === "song" || active!.kind === "album" ? extra.artist ?? i.channel ?? null : null;
          return { kind: active!.kind, title: cleanTitle(i.title ?? ""), subtitle: byline, image: i.avatar_url ?? i.thumb ?? extra.cover ?? null,
                   platform: s.id, time_s: i.time_s };
        });
      }));
      // several apps make one list, ranked by time spent; the same title from two apps is listed once
      const seen = new Set<string>();
      const items = lists.flat().sort((a, b) => b.time_s - a.time_s).filter((x) => {
        const key = x.title.toLowerCase().replace(/[^a-z0-9]+/g, "");
        if (!x.title || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map(({ time_s: _t, ...c }) => c);
      return { items, more };
    },
  });
  const shown = (q.data?.items ?? []).filter((x) => x.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const canMore = !searching && !!q.data?.more && !q.isFetching;
  // one trip to the bottom asks for exactly one more page, however many scroll events fire
  const asked = useRef(false);
  useEffect(() => { asked.current = false; }, [q.data]);
  const onScroll = (e: React.UIEvent<HTMLUListElement>) => {
    const el = e.currentTarget;
    if (canMore && !asked.current && el.scrollTop + el.clientHeight >= el.scrollHeight - 80) {
      asked.current = true;
      setPages((n) => n + 1);
    }
  };
  if (!kinds.length) return null;
  return (
    <div className="relative shrink-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              className="shelf-focus flex aspect-[2/3] w-[118px] flex-col items-center justify-center gap-2 border-[3px] border-dashed sm:w-[132px]"
              style={{ borderColor: MUSTARD, color: MUSTARD }}>
        <span className="font-shelf-display text-[44px] leading-none">+</span>
        <span className="px-2 text-center font-shelf-mono text-[11px] uppercase leading-tight">Add a favorite</span>
      </button>
      {open && (
        <Modal title="Add to your top shelf" onClose={() => setOpen(false)} tall>
          {/* every kind visible at once: they wrap onto a second line rather than scroll out of sight */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {kinds.map((k) => (
              <button key={k.kind} type="button" onClick={() => setKind(k.kind)} aria-pressed={active?.kind === k.kind}
                      className="shelf-focus h-8 shrink-0 border-2 px-3 font-shelf-display text-[17px] uppercase leading-none"
                      style={{ borderColor: INK, background: active?.kind === k.kind ? INK : "transparent", color: active?.kind === k.kind ? PAPER : INK }}>{k.label}</button>
            ))}
          </div>
          <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search everything you've played…" aria-label="Search"
                 className="shelf-focus mt-3 h-10 w-full border-2 px-3 text-[15px] outline-none" style={{ borderColor: INK, background: CARD }} />
          <ul onScroll={onScroll} className="m-0 mt-2 min-h-0 flex-1 list-none overflow-auto p-0">
            {q.isLoading && <li className="py-2 text-[14px]">Loading…</li>}
            {!q.isLoading && searching && !q.isFetching && !shown.length && <li className="py-2 text-[14px]" style={{ color: SOFT }}>Nothing you've played matches that.</li>}
            {shown.map((x, i) => (
              <li key={`${x.platform}-${i}`}>
                <button type="button" onClick={() => { onPick(x); setOpen(false); setFilter(""); }}
                        className="shelf-focus flex w-full items-center gap-3 px-1 py-1.5 text-left hover:bg-[#EDE3D0]">
                  {x.image ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-12 w-9 shrink-0 object-cover" /> : <span className="h-12 w-9 shrink-0" style={{ background: "#E3D8C2" }} />}
                  <span className="min-w-0"><span className="block truncate text-[15px] font-bold">{x.title}</span><span className="block truncate text-[13px]" style={{ color: SOFT }}>{x.subtitle}</span></span>
                </button>
              </li>
            ))}
            {!searching && q.data?.more && (
              <li className="py-3 text-center font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>
                {q.isFetching ? "Loading more…" : <button type="button" onClick={() => setPages((n) => n + 1)} className="shelf-focus underline underline-offset-4">Load 40 more</button>}
              </li>
            )}
          </ul>
        </Modal>
      )}
    </div>
  );
}

function BannerChooser({ edit }: { edit: Edit }) {
  const [open, setOpen] = useState(false);
  const toggle = (id: string) => {
    const b = edit.d.banner_apps;
    edit.setD({ ...edit.d, banner_apps: b.includes(id) ? b.filter((x) => x !== id) : b.length < 3 ? [...b, id] : b });
  };
  return (
    <div className="relative shrink-0 self-stretch">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              className="shelf-focus flex h-full min-h-[120px] w-[66px] items-center justify-center border-[3px] border-dashed"
              style={{ borderColor: MUTED, color: MUTED }}>
        <span className="shelf-vertical font-shelf-mono text-[11px] uppercase">{edit.d.banner_apps.length ? "Change books" : "+ App books"}</span>
      </button>
      {open && (
        <Modal title="Up to 3 app books" onClose={() => setOpen(false)}>
          <div className="mt-4 flex flex-wrap gap-2">
            {edit.mine.map((x) => {
              const on = edit.d.banner_apps.includes(x.id);
              return (
                <button key={x.id} type="button" onClick={() => toggle(x.id)} aria-pressed={on}
                        className="shelf-focus h-10 border-2 px-3 font-shelf-display text-[19px] uppercase leading-none"
                        style={{ borderColor: INK, background: on ? MUSTARD : "transparent", opacity: !on && edit.d.banner_apps.length >= 3 ? 0.35 : 1 }}>
                  {on ? `${edit.d.banner_apps.indexOf(x.id) + 1} · ` : ""}{x.name}
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => setOpen(false)} className="shelf-focus mt-5 h-11 self-start px-6 text-[15px] font-bold" style={{ background: INK, color: PAPER }}>Done</button>
        </Modal>
      )}
    </div>
  );
}

/** One spine per year, as thick as its hours, colored by that year's biggest app; open one for the split. */
function YearSpines({ years, apps }: { years: YearRow[]; apps: ProfileApp[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const colors = shelfColors([...new Set([...apps.map((a) => a.id), ...years.flatMap((y) => Object.keys(y.by_app))])]);
  const names = Object.fromEntries(apps.map((a) => [a.id, a.name]));
  const max = Math.max(1, ...years.map((y) => y.hours));
  return (
    <>
      {years.map((y) => {
        const top = Object.entries(y.by_app).sort((a, b) => b[1] - a[1])[0]?.[0];
        const c = top ? colors[top] : { bg: "#3A342C", fg: CREAM };
        const w = 40 + Math.round(52 * Math.sqrt(y.hours / max));
        const isOpen = open === y.year;
        return (
          <div key={y.year} className="relative shrink-0">
            <button type="button" onClick={() => setOpen(isOpen ? null : y.year)} aria-expanded={isOpen}
                    aria-label={`${y.year}: ${num(Math.round(y.hours))} hours`}
                    className="shelf-focus shelf-tip flex h-[150px] flex-col items-center justify-between py-2.5"
                    style={{ width: w, background: c.bg, color: c.fg, outline: isOpen ? `3px solid ${MUSTARD}` : undefined, outlineOffset: 2 }}>
              <span className="flex flex-col items-center leading-none">
                <span className="font-shelf-mono text-[11px]">{short(Math.round(y.hours))}</span>
                <span className="mt-0.5 font-shelf-mono text-[9px] uppercase">hrs</span>
              </span>
              <span className="shelf-vertical font-shelf-display text-[30px] leading-none">{y.year}</span>
            </button>
            {isOpen && (
              <Modal title={String(y.year)} onClose={() => setOpen(null)}>
                <p className="m-0 mt-1 font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>{num(Math.round(y.hours))} hours</p>
                <ul className="m-0 mt-3 list-none p-0">
                  {Object.entries(y.by_app).sort((a, b) => b[1] - a[1]).map(([id, h]) => (
                    <li key={id} className="flex items-center justify-between gap-2 py-0.5 text-[14px]">
                      <span className="flex items-center gap-2"><span className="h-3 w-3" style={{ background: colors[id]?.bg }} />{names[id] ?? id}</span>
                      <span className="font-shelf-mono text-[12px]">{num(Math.round(h))} h</span>
                    </li>
                  ))}
                </ul>
              </Modal>
            )}
          </div>
        );
      })}
    </>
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
function AppsRecord({ apps, edit, vis, setVis }: { apps: ProfileApp[]; edit?: Edit; vis: (k: string) => Vis; setVis: (k: string, v: Vis) => void }) {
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
    </ul>
  );
}

function BindingCard({ binding, total }: { binding: ReturnType<typeof bindingOf>; total: number }) {
  const next = binding.next;
  const pct = next ? Math.min(100, ((total - binding.from) / (next.from - binding.from)) * 100) : 100;
  return (
    <>
      <p className="m-0 font-shelf-display text-[44px] uppercase leading-none">{binding.name}</p>
      <p className="m-0 mt-1 text-[15px]" style={{ color: SOFT }}>{num(Math.round(total))} hours across every app</p>
      <div className="mt-4 flex gap-1">
        {BINDINGS.map((b) => (
          <span key={b.name} className="h-3 flex-1" style={{ background: total >= b.from ? b.plank : "#E3D8C2" }} title={`${b.name}: ${num(b.from)}+ h`} />
        ))}
      </div>
      {next ? (
        <>
          <div className="mt-4 h-3 border-2" style={{ borderColor: INK }}><div className="h-full" style={{ width: `${pct}%`, background: INK }} /></div>
          <p className="m-0 mt-2 font-shelf-mono text-[12px] uppercase">{num(Math.ceil(next.from - total))} h to {next.name}</p>
        </>
      ) : <p className="m-0 mt-3 font-shelf-mono text-[12px] uppercase">The biggest collection there is.</p>}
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
