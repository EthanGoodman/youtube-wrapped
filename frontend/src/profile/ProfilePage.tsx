/* A person's profile at /@username: a banner of three apps drawn as book spines, picture, name, bio,
   favorites and their apps' numbers. The server decides what each viewer may see; this page only shows
   what it's sent. Your own profile is the editor: change things where they are, with a save bar that's
   always at the bottom, so there's never an "empty profile", only bright spots to fill in. */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, PlatformSummary, TopResponse, appToken, csrfToken, getJson, sendJson, usePlatforms } from "../api";
import { compact, num } from "../format";
import { HubLink } from "../platform";
import { shelfColors } from "../themes";
import { useMe } from "../account/AccountPages";

const INK = "#1A1714";
const PAPER = "#F4EEE3";
const CARD = "#FBF6EC";
const SOFT = "#5C5348";
const MUSTARD = "#E2A93B";
const RED = "#B8322A";
const TEAL = "#2E6B63";

type Vis = "public" | "friends" | "private";
type Kind = "game" | "song" | "show" | "album";
interface Favorite { title: string; subtitle: string | null; image: string | null; platform: string }
interface ProfileApp { id: string; name: string; family: string; hours: number | null; count: number | null; unit: string | null; since: string | null }
interface Profile {
  username: string; display_name: string | null; bio: string | null; avatar: string | null; account_private: boolean;
  is_owner: boolean; banner: ProfileApp[]; favorites: Partial<Record<Kind, Favorite>> | null; apps: ProfileApp[] | null;
  visibility?: Record<string, Vis>; banner_apps?: string[];
}

const KINDS: { kind: Kind; label: string; platforms: string[]; path: string }[] = [
  { kind: "game", label: "Game", platforms: ["steam", "playstation", "epic"], path: "top/channels" },
  { kind: "song", label: "Song", platforms: ["spotify"], path: "top/videos" },
  { kind: "show", label: "Show", platforms: ["netflix", "crunchyroll", "prime_video"], path: "top/channels" },
  { kind: "album", label: "Album", platforms: ["spotify"], path: "top/albums" },
];
/** Each favorite has its own color, so the row reads as four different things at a glance. */
const KIND_COLOR: Record<Kind, { bg: string; fg: string }> = {
  game: { bg: MUSTARD, fg: INK }, song: { bg: TEAL, fg: PAPER }, show: { bg: RED, fg: "#fff" }, album: { bg: INK, fg: PAPER },
};
const VIS_LABEL: Record<Vis, string> = { public: "Everyone", friends: "Friends", private: "Only me" };

function useProfile(username: string) {
  return useQuery<Profile, ApiError>({ queryKey: ["profile", username], queryFn: () => getJson(`/api/profiles/${encodeURIComponent(username)}`), retry: false });
}

const hoursText = (a: ProfileApp) => (a.hours != null ? `${num(Math.round(a.hours))} hrs` : a.count != null ? `${compact(a.count)} ${a.unit ?? ""}`.trim() : "");

interface Draft {
  display_name: string; bio: string; account_private: boolean; banner_apps: string[];
  favorites: Partial<Record<Kind, Favorite | null>>; visibility: Record<string, Vis>;
}

const draftOf = (p: Profile): Draft => ({
  display_name: p.display_name ?? "", bio: p.bio ?? "", account_private: p.account_private, banner_apps: p.banner_apps ?? [],
  favorites: { ...(p.favorites ?? {}) }, visibility: { favorites: "public", apps: "public", ...(p.visibility ?? {}) },
});

export function ProfilePage({ username }: { username: string }) {
  const q = useProfile(username.toLowerCase());
  const p = q.data;
  useEffect(() => {
    document.title = p ? `${p.display_name || "@" + p.username} · My Media Shelf` : "My Media Shelf";
  }, [p]);
  return (
    <div className="min-h-screen font-shelf-sans" style={{ background: PAPER, color: INK }}>
      <TopStrip />
      {q.error ? (
        <div className="mx-auto max-w-[1200px] px-4 py-16 sm:px-12">
          <h1 className="m-0 font-shelf-display text-[64px] font-normal uppercase leading-none">No one here</h1>
          <p className="mt-3 text-[18px]">There's no profile called @{username}.</p>
        </div>
      ) : !p ? <div className="h-[60vh]" /> : p.is_owner ? <OwnProfile key={p.username} p={p} /> : <VisitorProfile p={p} />}
    </div>
  );
}

/** What a visitor sees: only what the server sent, nothing to fill in. */
function VisitorProfile({ p }: { p: Profile }) {
  const hidden = p.favorites === null && p.apps === null;
  const favs = KINDS.filter((k) => p.favorites?.[k.kind]);
  return (
    <>
      <Banner apps={p.banner} />
      <div className="mx-auto max-w-[1344px] px-4 pb-16 sm:px-6 lg:px-12">
        <div className="-mt-16 sm:-mt-20"><Avatar p={p} /></div>
        <h1 className="m-0 mt-4 break-words font-shelf-display font-normal uppercase leading-[0.95]" style={{ fontSize: "clamp(44px, 6vw, 80px)" }}>
          {p.display_name || p.username}
        </h1>
        <p className="m-0 mt-1 font-shelf-mono text-[14px]" style={{ color: SOFT }}>@{p.username}{p.account_private ? " · private account" : ""}</p>
        {p.bio && <p className="m-0 mt-4 max-w-2xl whitespace-pre-line text-[18px] leading-snug">{p.bio}</p>}
        {hidden && (
          <p className="mt-10 inline-block border-2 px-5 py-4 text-[17px]" style={{ borderColor: INK, background: MUSTARD }}>
            {p.account_private ? "This account is private." : "Nothing here is shared with you yet."}
          </p>
        )}
        {favs.length > 0 && (
          <Block title="Favorites" color={RED}>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {favs.map((k) => <FavoriteCard key={k.kind} k={k} f={p.favorites![k.kind]!} />)}
            </div>
          </Block>
        )}
        {p.apps && p.apps.length > 0 && <Block title="On the shelf" color={TEAL}><AppsGrid apps={p.apps} /></Block>}
      </div>
    </>
  );
}

/** Your own profile is the editor: change things where they are, then save from the bar at the bottom. */
function OwnProfile({ p }: { p: Profile }) {
  const qc = useQueryClient();
  const platforms = usePlatforms().data ?? [];
  const mine = platforms.filter((x) => x.has_data && x.shelf !== false);
  const [d, setD] = useState<Draft>(() => draftOf(p));
  const [saved, setSaved] = useState<Draft>(() => draftOf(p));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [avatar, setAvatar] = useState(p.avatar);
  const [bannerOpen, setBannerOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const vis = (key: string): Vis => d.visibility[key] ?? "public";
  const setVis = (key: string, v: Vis) => setD({ ...d, visibility: { ...d.visibility, [key]: v } });

  // closing the tab with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      await sendJson("PUT", "/api/profile/apps", { apps: shelfApps(platforms) });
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

  const toggleBanner = (id: string) => setD((s) => ({
    ...s, banner_apps: s.banner_apps.includes(id) ? s.banner_apps.filter((x) => x !== id) : s.banner_apps.length < 3 ? [...s.banner_apps, id] : s.banner_apps,
  }));
  // what you pick shows right away, with your shelf's numbers
  const shelf = shelfApps(platforms);
  const asApp = (m: PlatformSummary): ProfileApp => {
    const a = shelf.find((x) => x.id === m.id);
    return { id: m.id, name: m.name, family: m.family ?? "", hours: a?.hours ?? null, count: a?.count ?? null, unit: a?.unit ?? null, since: a?.since ?? null };
  };
  const bannerApps = d.banner_apps.map((id) => mine.find((m) => m.id === id)).filter((m): m is PlatformSummary => !!m).map(asApp);

  return (
    <div className="pb-28">
      <div className="relative">
        <Banner apps={bannerApps} />
        <button type="button" onClick={() => setBannerOpen((o) => !o)} aria-expanded={bannerOpen}
                className="shelf-focus absolute left-4 top-4 h-10 border-2 border-[#EDE7DC] bg-[#141312] px-3 font-shelf-mono text-[12px] uppercase text-[#EDE7DC] hover:bg-[#EDE7DC] hover:text-[#141312] sm:left-6 lg:left-[max(3rem,calc((100vw-1344px)/2+3rem))]">
          {bannerOpen ? "Done" : d.banner_apps.length ? "Edit banner" : "+ Banner"}
        </button>
      </div>
      {bannerOpen && (
        <div className="bg-[#141312] pb-5 pt-1">
          <div className="mx-auto flex max-w-[1344px] flex-wrap gap-2 px-4 sm:px-6 lg:px-12">
            {mine.map((x) => {
              const on = d.banner_apps.includes(x.id);
              return (
                <button key={x.id} type="button" onClick={() => toggleBanner(x.id)} aria-pressed={on}
                        className="shelf-focus h-10 border-2 px-4 font-shelf-display text-[20px] uppercase leading-none"
                        style={{ borderColor: "#EDE7DC", background: on ? MUSTARD : "transparent", color: on ? INK : "#EDE7DC", opacity: !on && d.banner_apps.length >= 3 ? 0.35 : 1 }}>
                  {on ? `${d.banner_apps.indexOf(x.id) + 1} · ` : ""}{x.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mx-auto max-w-[1344px] px-4 sm:px-6 lg:px-12">
        <section className="flex items-end justify-between gap-4">
          <button type="button" onClick={() => fileRef.current?.click()} aria-label={avatar ? "Change your picture" : "Add a picture"}
                  className="shelf-focus group relative -mt-16 rounded-full sm:-mt-20">
            <Avatar p={{ avatar, username: p.username, display_name: d.display_name }} />
            <span className="absolute inset-0 flex items-center justify-center rounded-full bg-[#1A1714]/60 font-shelf-mono text-[12px] uppercase text-[#F4EEE3] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              {avatar ? "Change" : "Add photo"}
            </span>
            <span aria-hidden className="absolute bottom-1 right-1 flex h-9 w-9 items-center justify-center rounded-full border-2 font-shelf-display text-[22px] leading-none" style={{ background: MUSTARD, borderColor: INK }}>+</span>
          </button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden"
                 onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
          <label className="shelf-focus flex cursor-pointer items-center gap-2 border-2 px-3 py-2 text-[14px] font-bold"
                 style={{ borderColor: INK, background: d.account_private ? INK : TEAL, color: PAPER }}>
            <input type="checkbox" className="sr-only" checked={d.account_private} onChange={(e) => setD({ ...d, account_private: e.target.checked })} />
            {d.account_private ? "Private account" : "Public account"}
          </label>
        </section>

        <input value={d.display_name} maxLength={50} placeholder={p.username} aria-label="Display name"
               onChange={(e) => setD({ ...d, display_name: e.target.value })}
               className="shelf-focus mt-4 w-full border-b-2 border-dashed border-transparent bg-transparent font-shelf-display uppercase leading-[0.95] outline-none placeholder:text-[#B9AE9C] hover:border-[#B9AE9C] focus:border-[#1A1714]"
               style={{ fontSize: "clamp(44px, 6vw, 80px)" }} />
        <p className="m-0 mt-1 font-shelf-mono text-[14px]" style={{ color: SOFT }}>@{p.username}</p>
        <textarea value={d.bio} maxLength={280} rows={2} placeholder="Say something about what you watch, play and listen to…" aria-label="Bio"
                  onChange={(e) => setD({ ...d, bio: e.target.value })}
                  className="shelf-focus mt-4 block w-full max-w-2xl resize-none border-2 border-dashed border-transparent bg-transparent p-1 text-[18px] leading-snug outline-none placeholder:text-[#B9AE9C] hover:border-[#B9AE9C] focus:border-[#1A1714]" />

        <Block title="Favorites" color={RED} vis={vis("favorites")} onVis={(v) => setVis("favorites", v)}>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {KINDS.map((k) => (
              <FavoriteSlot key={k.kind} k={k} platforms={mine} value={d.favorites[k.kind] ?? null}
                            onChange={(v) => setD({ ...d, favorites: { ...d.favorites, [k.kind]: v } })} />
            ))}
          </div>
        </Block>

        <Block title="On the shelf" color={TEAL} vis={vis("apps")} onVis={(v) => setVis("apps", v)}>
          {mine.length ? (
            <AppsGrid apps={mine.map(asApp)} control={(a) => <VisPicker value={vis(`app:${a.id}`)} onChange={(v) => setVis(`app:${a.id}`, v)} label={`Who sees ${a.name}`} compact />} />
          ) : (
            <HubLink to="/sources" className="shelf-focus inline-flex h-[140px] w-full items-center justify-center border-[3px] border-dashed text-[17px] font-bold no-underline sm:w-[280px]" style={{ borderColor: TEAL, color: INK, background: `${TEAL}22` }}>
              + Add an app to your shelf
            </HubLink>
          )}
        </Block>
      </div>

      {/* always here: what's changed, and saving it */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t-[3px] pb-[env(safe-area-inset-bottom)]" style={{ background: INK, borderColor: MUSTARD }}>
        <div className="mx-auto flex max-w-[1344px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-12">
          <span role="status" className="font-shelf-mono text-[13px] uppercase" style={{ color: note?.error ? "#F08A7E" : dirty ? MUSTARD : "#A39B8D" }}>
            {note?.error ? note.text : dirty ? "Unsaved changes" : note?.text ?? "Everything's saved"}
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={!dirty || busy} onClick={() => { setD(saved); setNote(null); }}
                    className="shelf-focus h-11 border-2 px-4 text-[15px] font-bold disabled:opacity-40" style={{ borderColor: "#EDE7DC", color: "#EDE7DC" }}>
              Discard
            </button>
            <button type="button" disabled={!dirty || busy} onClick={save}
                    className="shelf-focus h-11 px-6 text-[15px] font-bold disabled:opacity-40" style={{ background: MUSTARD, color: INK }}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TopStrip() {
  return (
    <div className="bg-[#141312] text-[#EDE7DC]">
      <div className="mx-auto flex max-w-[1344px] items-center justify-between gap-4 px-4 py-5 sm:px-6 lg:px-12">
        <HubLink to="/" className="shelf-focus font-shelf-display text-[26px] uppercase leading-none tracking-[0.06em] text-[#EDE7DC] no-underline">My Media Shelf</HubLink>
        <HubLink to="/" className="shelf-focus text-[15px] font-medium text-[#EDE7DC] underline underline-offset-4">Back to the shelf</HubLink>
      </div>
    </div>
  );
}

/** Up to three apps as book spines on a plank, standing on the right so the picture never covers them. */
function Banner({ apps }: { apps: ProfileApp[] }) {
  const colors = shelfColors(apps.map((a) => a.id));
  const max = Math.max(1, ...apps.map((a) => a.hours ?? 0));
  return (
    <div className="bg-[#141312]">
      <div className="mx-auto flex h-[200px] max-w-[1344px] items-end justify-end gap-2 px-4 sm:h-[250px] sm:gap-3 sm:px-6 lg:px-12">
        {apps.map((a) => {
          const h = a.hours != null ? 0.55 + 0.45 * Math.sqrt(a.hours / max) : 0.6;
          return (
            <div key={a.id} className="flex flex-col items-center justify-between overflow-hidden px-1 py-3"
                 style={{ background: colors[a.id].bg, color: colors[a.id].fg, height: `${h * 100}%`, width: "clamp(62px, 13vw, 140px)" }}>
              <span className="text-center font-shelf-display leading-none" style={{ fontSize: "clamp(15px, 2vw, 24px)" }}>{hoursText(a).toUpperCase()}</span>
              <span className="shelf-vertical font-shelf-display uppercase leading-none" style={{ fontSize: "clamp(26px, 3.6vw, 48px)" }}>{a.name}</span>
            </div>
          );
        })}
      </div>
      <div className="shelf-line" />
    </div>
  );
}

function Avatar({ p, size = 128 }: { p: Pick<Profile, "avatar" | "username" | "display_name">; size?: number }) {
  return p.avatar ? (
    <img src={p.avatar} alt="" className="block shrink-0 rounded-full border-[3px] object-cover" style={{ width: size, height: size, borderColor: INK, background: CARD }} />
  ) : (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full border-[3px] font-shelf-display uppercase"
          style={{ width: size, height: size, borderColor: INK, background: MUSTARD, fontSize: size * 0.45 }}>
      {(p.display_name || p.username).charAt(0)}
    </span>
  );
}

/** A section: its name on a colored tab, and (on your own profile) who may see it. */
function Block({ title, color, vis, onVis, children }: { title: string; color: string; vis?: Vis; onVis?: (v: Vis) => void; children: React.ReactNode }) {
  return (
    <section className="mt-12">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 inline-block px-3 py-1.5 font-shelf-display text-[26px] font-normal uppercase leading-none" style={{ background: color, color: "#fff" }}>{title}</h2>
        {vis && onVis && <VisPicker value={vis} onChange={onVis} label={`Who sees ${title.toLowerCase()}`} />}
      </div>
      {children}
    </section>
  );
}

function FavoriteCard({ k, f }: { k: (typeof KINDS)[number]; f: Favorite }) {
  const c = KIND_COLOR[k.kind];
  return (
    <article className="flex h-full flex-col overflow-hidden border-2" style={{ borderColor: INK, background: c.bg, color: c.fg }}>
      <div className="aspect-[2/3] w-full border-b-2" style={{ background: "#E3D8C2", borderColor: INK }}>
        {f.image && <img src={f.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}
      </div>
      <div className="flex-1 p-3">
        <span className="font-shelf-mono text-[11px] uppercase opacity-80">Favorite {k.label.toLowerCase()}</span>
        <p className="m-0 mt-1 text-[16px] font-bold leading-tight">{f.title}</p>
        {f.subtitle && <p className="m-0 text-[14px] opacity-80">{f.subtitle}</p>}
      </div>
    </article>
  );
}

function AppsGrid({ apps, control }: { apps: ProfileApp[]; control?: (a: ProfileApp) => React.ReactNode }) {
  const colors = shelfColors(apps.map((a) => a.id));
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {apps.map((a) => (
        <div key={a.id} className="flex min-h-[140px] flex-col justify-between gap-2 p-4" style={{ background: colors[a.id].bg, color: colors[a.id].fg }}>
          <span className="font-shelf-display text-[30px] uppercase leading-[0.9]">{a.name}</span>
          <span className="font-shelf-mono text-[12px] uppercase leading-tight">
            {hoursText(a)}{a.since ? <><br />since {a.since.slice(0, 4)}</> : null}
          </span>
          {control && <div className="bg-[#F4EEE3] text-[#1A1714]">{control(a)}</div>}
        </div>
      ))}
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

function VisPicker({ value, onChange, label, compact = false }: { value: Vis; onChange: (v: Vis) => void; label: string; compact?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} className={`flex border-2 ${compact ? "w-full" : ""}`} style={{ borderColor: INK, background: compact ? undefined : CARD }}>
      {(Object.keys(VIS_LABEL) as Vis[]).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
                className={`shelf-focus font-shelf-mono uppercase ${compact ? "h-7 flex-1 px-1 text-[10px]" : "h-9 px-3 text-[12px]"}`}
                style={{ background: value === v ? INK : "transparent", color: value === v ? PAPER : INK }}>
          {compact && v === "private" ? "Me" : VIS_LABEL[v]}
        </button>
      ))}
    </div>
  );
}

interface Candidate { title: string; subtitle: string | null; image: string | null; platform: string }

/** A favorite on your own profile: the card, or a bright "+" slot; clicking either opens the chooser. */
function FavoriteSlot({ k, platforms, value, onChange }: {
  k: (typeof KINDS)[number]; platforms: PlatformSummary[]; value: Favorite | null; onChange: (v: Favorite | null) => void;
}) {
  const sources = platforms.filter((x) => k.platforms.includes(x.id));
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const c = KIND_COLOR[k.kind];
  const q = useQuery<Candidate[]>({
    queryKey: ["fav-candidates", k.kind, sources.map((s) => s.id).join(",")],
    enabled: open && sources.length > 0,
    queryFn: async () => {
      const lists = await Promise.all(sources.map(async (s) => {
        const r = await getJson<TopResponse>(`/api/${k.path}?platform=${s.id}&range=all&limit=40`);
        return r.items.map((i) => {
          const extra = i as unknown as Record<string, string | null | undefined>;
          return { title: i.title ?? "", subtitle: extra.artist ?? i.channel ?? s.name, image: i.avatar_url ?? i.thumb ?? extra.cover ?? null, platform: s.id };
        });
      }));
      return lists.flat().filter((x) => x.title);
    },
  });
  const shown = (q.data ?? []).filter((x) => x.title.toLowerCase().includes(filter.toLowerCase())).slice(0, 24);
  const app = k.kind === "song" || k.kind === "album" ? "Spotify" : k.kind === "game" ? "a game app" : "a shows app";
  return (
    <div className="relative">
      {value ? (
        <div className="relative h-full">
          <button type="button" onClick={() => setOpen(true)} className="shelf-focus block h-full w-full text-left" aria-label={`Change your favorite ${k.label.toLowerCase()}`}>
            <FavoriteCard k={k} f={value} />
          </button>
          <button type="button" onClick={() => onChange(null)} aria-label={`Remove your favorite ${k.label.toLowerCase()}`}
                  className="shelf-focus absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full border-2 bg-[#F4EEE3] font-shelf-display text-[20px] leading-none" style={{ borderColor: INK }}>×</button>
        </div>
      ) : (
        <button type="button" onClick={() => sources.length && setOpen(true)} disabled={!sources.length}
                className="shelf-focus flex aspect-[2/3] w-full flex-col items-center justify-center gap-2 border-[3px] border-dashed p-4 text-center disabled:cursor-not-allowed"
                style={{ borderColor: c.bg, background: `${c.bg}22`, color: INK }}>
          <span className="flex h-14 w-14 items-center justify-center rounded-full font-shelf-display text-[36px] leading-none" style={{ background: c.bg, color: c.fg }}>+</span>
          <span className="font-shelf-display text-[24px] uppercase leading-none">Favorite {k.label}</span>
          {!sources.length && <span className="text-[13px]" style={{ color: SOFT }}>Add {app} to your shelf first</span>}
        </button>
      )}
      {open && (
        <div role="dialog" aria-label={`Pick your favorite ${k.label.toLowerCase()}`}
             className="absolute left-0 top-0 z-30 w-[min(320px,85vw)] border-2 p-3 shadow-[6px_6px_0_#1A1714]" style={{ background: PAPER, borderColor: INK }}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-shelf-display text-[22px] uppercase leading-none">Favorite {k.label}</span>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="shelf-focus font-shelf-display text-[24px] leading-none">×</button>
          </div>
          <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search your top ones…" aria-label={`Search ${k.label.toLowerCase()}s`}
                 className="shelf-focus h-10 w-full border-2 px-3 text-[15px] outline-none" style={{ borderColor: INK, background: CARD }} />
          <ul className="m-0 mt-2 max-h-72 list-none overflow-auto p-0">
            {q.isLoading && <li className="py-2 text-[14px]">Loading…</li>}
            {shown.map((x, i) => (
              <li key={`${x.platform}-${i}`}>
                <button type="button" onClick={() => { onChange(x); setOpen(false); }}
                        className="shelf-focus flex w-full items-center gap-3 px-1 py-1.5 text-left hover:bg-[#EDE3D0]">
                  {x.image ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-10 w-8 shrink-0 object-cover" /> : <span className="h-10 w-8 shrink-0" style={{ background: "#E3D8C2" }} />}
                  <span className="min-w-0"><span className="block truncate text-[15px] font-bold">{x.title}</span><span className="block truncate text-[13px]" style={{ color: SOFT }}>{x.subtitle}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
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
