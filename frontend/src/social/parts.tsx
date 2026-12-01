/* Pieces of the social pages: the top-bar links, the friend button, and the taste match. */
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ApiError, HAS_SOCIAL } from "../api";
import { HubLink } from "../platform";
import { useMe } from "../account/AccountPages";
import { UserMenu } from "../profile/ProfilePage";
import { Avatar, CREAM, INK, MUSTARD, MUTED, PAPER, RED, SOFT, TEAL, bindingOf } from "../profile/kit";
import { BothLove, Match, Person, Relationship, useFriendsSummary, useRelationActions } from "./social";

// ------------------------------------------------------------------ top bar

/** The links on every page outside the stats pages: Shelf, Explore, Friends (with waiting requests),
 *  Add an app, and you. */
export function MainNav({ shelf = true }: { shelf?: boolean }) {
  const me = useMe();
  const signedIn = !!me.data?.user;
  const summary = useFriendsSummary(signedIn && HAS_SOCIAL);
  const { pathname } = useLocation();
  const n = summary.data?.incoming ?? 0;
  const link = (to: string, label: React.ReactNode, here: boolean) => (
    <HubLink to={to} aria-current={here ? "page" : undefined}
             className={`shelf-focus inline-flex items-center gap-1.5 underline-offset-4 ${here ? "text-[#E2A93B] no-underline" : "text-[#EDE7DC] underline"}`}>
      {label}
    </HubLink>
  );
  return (
    <nav aria-label="Main" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[15px] font-medium">
      {shelf && link("/", "Shelf", pathname === "/")}
      {signedIn && HAS_SOCIAL && link("/explore", "Explore", pathname.startsWith("/explore"))}
      {signedIn && HAS_SOCIAL && link("/friends", <>Friends{n > 0 && (
        <span aria-label={`${n} waiting`} className="inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 font-shelf-mono text-[11px] no-underline"
              style={{ background: MUSTARD, color: INK }}>{n}</span>)}</>, pathname.startsWith("/friends"))}
      {link("/sources", "Add an app", pathname.startsWith("/sources"))}
      <UserMenu />
    </nav>
  );
}

// ------------------------------------------------------------------ the friend button

/** Add friend / Requested / Accept / Friends ▾, plus a ⋯ menu to block. `dark` for the night header. */
export function RelationButton({ username, relationship, dark = false, small = false, menu: withMenu = true }: { username: string; relationship: Relationship; dark?: boolean; small?: boolean; menu?: boolean }) {
  const act = useRelationActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [menu]);
  if (relationship === "self") return null;
  const go = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setMenu(false);
    try { await f(); } catch (e) { setError(e instanceof ApiError ? e.message : "That didn't work. Try again."); } finally { setBusy(false); }
  };
  const fg = dark ? CREAM : INK;
  const h = small ? "h-9 px-3 text-[13px]" : "h-12 px-5 text-[16px]";
  const solid = `shelf-focus ${h} font-bold disabled:opacity-50`;
  const block = () => { if (window.confirm(`Block @${username}? You'll stop being friends and won't see each other anywhere.`)) go(() => act.block(username)); };
  const menuItem = "shelf-focus block w-full px-4 py-2.5 text-left text-[15px] font-bold hover:bg-[#EDE3D0]";

  return (
    <div ref={ref} className="relative flex flex-wrap items-center gap-2">
      {relationship === "none" && <button type="button" disabled={busy} onClick={() => go(() => act.add(username))} className={solid} style={{ background: MUSTARD, color: INK }}>Add friend</button>}
      {relationship === "outgoing" && <button type="button" disabled={busy} onClick={() => go(() => act.cancel(username))} title="Click to cancel the request" className={`${solid} border-2`} style={{ borderColor: fg, color: fg }}>Requested</button>}
      {relationship === "incoming" && (
        <>
          <button type="button" disabled={busy} onClick={() => go(() => act.accept(username))} className={solid} style={{ background: TEAL, color: CREAM }}>Accept request</button>
          <button type="button" disabled={busy} onClick={() => go(() => act.decline(username))} className={`${solid} border-2`} style={{ borderColor: fg, color: fg }}>Decline</button>
        </>
      )}
      {relationship === "friends" ? (
        <button type="button" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}
                className={`${solid} inline-flex items-center gap-2 border-2`} style={{ borderColor: dark ? "#8FC7BC" : TEAL, color: dark ? "#8FC7BC" : TEAL }}>
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12l5 5 9-10" /></svg>
          Friends ▾
        </button>
      ) : withMenu && (
        <button type="button" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu} aria-label="More: block"
                className={`shelf-focus ${small ? "h-9 w-9" : "h-12 w-12"} border-2 text-[18px] font-bold`} style={{ borderColor: fg, color: fg }}>⋯</button>
      )}
      {menu && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 min-w-[180px] border-2 py-1" style={{ background: PAPER, borderColor: MUSTARD, color: INK }}>
          {relationship === "friends" && <button role="menuitem" type="button" className={menuItem} onClick={() => go(() => act.unfriend(username))}>Unfriend</button>}
          <button role="menuitem" type="button" className={menuItem} style={{ color: RED }} onClick={block}>Block @{username}</button>
        </div>
      )}
      {error && <span role="alert" className="basis-full text-[13px]" style={{ color: dark ? "#F08A7E" : RED }}>{error}</span>}
    </div>
  );
}

// ------------------------------------------------------------------ taste match

const KIND_BG: Record<string, string> = { show: RED, movie: "#C9A227", game: "#2A4FA0", song: TEAL, album: "#7A5C99", artist: "#A8366B", channel: CREAM };

function LoveRow({ x, boxed }: { x: BothLove; boxed: boolean }) {
  const square = ["song", "album", "artist", "channel"].includes(x.kind);
  const art = x.image
    ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" className={`${square ? "h-10 w-10" : "h-12 w-8"} ${x.kind === "channel" ? "rounded-full" : ""} shrink-0 object-cover`} />
    : <span className={`${square ? "h-10 w-10" : "h-12 w-8"} ${x.kind === "channel" ? "rounded-full" : ""} shrink-0`} style={{ background: KIND_BG[x.kind] ?? MUSTARD, outline: x.kind === "channel" ? `2px solid ${INK}` : undefined }} />;
  return (
    <li className={`flex items-center gap-2.5 ${boxed ? "border-2 p-2" : ""}`} style={{ borderColor: INK, background: boxed ? "#F7F2E8" : undefined }}>
      {art}
      <span className="min-w-0"><span className="block truncate font-bold">{x.title}</span><span className="block text-[13px]" style={{ color: SOFT }}>{x.reason}</span></span>
    </li>
  );
}

function Bars({ m, ink }: { m: Match; ink: boolean }) {
  return (
    <ul className="m-0 mt-4 flex list-none flex-col gap-2 p-0">
      {m.groups.map((g) => (
        <li key={g.name} className="grid items-center gap-2.5" style={{ gridTemplateColumns: "84px minmax(0,1fr) 44px" }}>
          <span className="font-bold">{g.name}</span>
          {g.percent == null ? (
            <span className="col-span-2 text-[14px]" style={{ color: SOFT }}>Not enough in common to say</span>
          ) : (
            <>
              <span className="h-3 border-2" style={{ borderColor: INK, background: "#F7F2E8" }}><span className="block h-full" style={{ width: `${g.percent}%`, background: ink ? INK : TEAL }} /></span>
              <span className="text-right font-shelf-mono text-[13px]">{g.percent}%</span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** For someone you're not friends with yet: big, right under their name. */
export function TasteBand({ name, m }: { name: string; m: Match }) {
  return (
    <section aria-label="Taste match" className="border-b-2" style={{ background: MUSTARD, borderColor: INK, color: INK }}>
      <div className="mx-auto flex max-w-[1344px] flex-wrap gap-x-12 gap-y-7 px-4 py-8 sm:px-6 lg:px-12">
        <div className="min-w-0 flex-[1_1_320px]">
          <h2 className="m-0 font-shelf-display text-[32px] font-normal uppercase leading-none">You and {name}</h2>
          <div className="mt-1.5 flex items-baseline gap-3"><span className="font-shelf-display text-[112px] leading-[0.8]">{m.percent}%</span><span className="font-shelf-mono text-[13px] uppercase">taste match</span></div>
          <Bars m={m} ink />
        </div>
        {m.both_love.length > 0 && (
          <div className="min-w-0 flex-[1_1_320px]">
            <h3 className="m-0 mb-3 font-shelf-mono text-[12px] font-medium uppercase">You both love</h3>
            <ul className="m-0 grid list-none gap-2.5 p-0" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
              {m.both_love.map((x) => <LoveRow key={`${x.kind}-${x.title}`} x={x} boxed />)}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

/** For a friend: the same match, quieter, at the bottom. */
export function TasteCard({ name, m }: { name: string; m: Match }) {
  return (
    <div className="flex flex-wrap gap-x-12 gap-y-6">
      <div className="min-w-0 flex-[1_1_300px]">
        <div className="flex items-baseline gap-2.5"><span className="font-shelf-display text-[72px] leading-[0.8]">{m.percent}%</span><span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>taste match with {name}</span></div>
        <Bars m={m} ink={false} />
      </div>
      {m.both_love.length > 0 && (
        <div className="min-w-0 flex-[1_1_300px]">
          <h3 className="m-0 mb-2.5 font-shelf-mono text-[12px] font-normal uppercase" style={{ color: SOFT }}>You both love</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">{m.both_love.map((x) => <LoveRow key={`${x.kind}-${x.title}`} x={x} boxed={false} />)}</ul>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ a person in a list

export function personLine(p: Person): string {
  const b = bindingOf(p.hours);
  return p.hours > 0 ? `${b.name} · ${Math.round(p.hours).toLocaleString()} hrs` : p.account_private ? "Private account" : "No apps shared yet";
}

export function PersonChip({ p, sub, dark = false }: { p: Person; sub?: string; dark?: boolean }) {
  return (
    <HubLink to={`/@${p.username}`} className="shelf-focus flex min-w-0 items-center gap-3 no-underline" style={{ color: dark ? CREAM : INK }}>
      <Avatar p={p} size={48} ring={dark ? CREAM : INK} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 truncate text-[17px] font-bold">{p.display_name || p.username}
          {p.account_private && <svg role="img" aria-label="Private account" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><rect x="5" y="11" width="14" height="10" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>}
        </span>
        <span className="block truncate font-shelf-mono text-[12px]" style={{ color: dark ? MUTED : SOFT }}>@{p.username}{sub ? ` · ${sub}` : ""}</span>
      </span>
    </HubLink>
  );
}
