/* /explore: find people (search, taste matches, same favorites, leaderboards, new shelves).
   /friends: your friends, requests waiting for you, and requests you've sent. */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, getJson } from "../api";
import { HubLink } from "../platform";
import { useMe } from "../account/AccountPages";
import { Avatar, CREAM, INK, MUSTARD, MUTED, SOFT, TEAL, bindingOf } from "../profile/kit";
import { MainNav, PersonChip, RelationButton, personLine } from "./parts";
import { ExploreData, LeaderRow, Person, useFriends } from "./social";

const CARD_BG = "#F7F2E8";
const LINE = "#D9CFBC";

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  useEffect(() => { document.title = `${title} · My Media Shelf`; }, [title]);
  return (
    <div className="min-h-screen bg-[#141312] font-shelf-sans text-[#EDE7DC]">
      <div className="shelf-page mx-auto max-w-[1344px] px-4 pb-20 pt-8 sm:px-6 lg:px-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <HubLink to="/" className="shelf-focus font-shelf-display text-[30px] uppercase leading-none tracking-[0.06em] text-[#EDE7DC] no-underline">My Media Shelf</HubLink>
          <MainNav />
        </header>
        {children}
      </div>
    </div>
  );
}

function SignInFirst({ what }: { what: string }) {
  return (
    <p className="mt-10 text-[18px]">
      <HubLink to="/login" className="shelf-focus font-bold text-[#E2A93B] underline underline-offset-4">Log in</HubLink> to {what}.
    </p>
  );
}

const H1 = ({ children }: { children: React.ReactNode }) => (
  <h1 className="m-0 font-shelf-display font-normal uppercase leading-[0.85]" style={{ fontSize: "clamp(64px, 9vw, 128px)" }}>{children}</h1>
);
const H2 = ({ children }: { children: React.ReactNode }) => (
  <h2 className="m-0 font-shelf-display text-[40px] font-normal uppercase leading-none">{children}</h2>
);

// ================================================================== Explore

export function ExplorePage() {
  const me = useMe();
  const signedIn = !!me.data?.user;
  const q = useQuery<ExploreData, ApiError>({ queryKey: ["explore"], queryFn: () => getJson("/api/explore"), enabled: signedIn, retry: false });
  if (me.isLoading) return <Frame title="Explore"><div /></Frame>;
  return (
    <Frame title="Explore">
      <section className="mt-12 flex flex-wrap items-end justify-between gap-x-12 gap-y-6 sm:mt-14">
        <H1>Explore</H1>
        {signedIn && <PeopleSearch />}
      </section>
      {!signedIn ? <SignInFirst what="find people with your taste" /> : (
        <>
          <Matches data={q.data} loading={q.isLoading} />
          {q.data && q.data.same_favorite.length > 0 && <SameFavorite data={q.data} />}
          <section className="mt-16 flex flex-wrap gap-6">
            <Leaderboard />
            <NewShelves people={q.data?.new ?? []} />
          </section>
        </>
      )}
    </Frame>
  );
}

/** Type a name: people drop down over the page, as you type. */
function PeopleSearch() {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 200); return () => clearTimeout(t); }, [text]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const q = useQuery<{ people: Person[] }>({ queryKey: ["people", term], queryFn: () => getJson(`/api/people/search?q=${encodeURIComponent(term)}`), enabled: term.length > 0 });
  const people = q.data?.people ?? [];
  const shown = open && term.length > 0;
  return (
    <div ref={box} className="relative z-30 w-full max-w-[520px] flex-[1_1_360px]" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <label className="flex h-[52px] items-center gap-3 border-2 px-4" style={{ borderColor: shown ? MUSTARD : CREAM, background: shown ? "#1E1C1A" : "transparent" }}>
        <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={shown ? MUSTARD : CREAM} strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
        <span className="sr-only">Search people</span>
        <input value={text} onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder="Search people by name or @username"
               role="combobox" aria-expanded={shown} aria-controls="people-results" autoComplete="off" maxLength={30}
               className="min-w-0 flex-1 border-0 bg-transparent text-[17px] text-[#EDE7DC] outline-none placeholder:text-[#A39B8D]" />
        {text && <button type="button" aria-label="Clear search" onClick={() => { setText(""); setTerm(""); }} className="shelf-focus h-8 w-8 text-[20px]" style={{ color: MUTED }}>×</button>}
      </label>
      {shown && (
        <ul id="people-results" role="listbox" className="absolute inset-x-0 top-full m-0 list-none border-2 border-t-0 p-0 py-1.5 shadow-[0_18px_40px_rgba(0,0,0,0.45)]" style={{ background: CARD_BG, borderColor: INK, color: INK }}>
          {q.isLoading && <li className="px-4 py-3 text-[15px]">Looking…</li>}
          {!q.isLoading && !people.length && <li className="px-4 py-3 text-[15px]" style={{ color: SOFT }}>No one by that name.</li>}
          {people.map((p) => (
            <li key={p.username} role="option" aria-selected={false}>
              <HubLink to={`/@${p.username}`} onClick={() => setOpen(false)} className="shelf-focus flex items-center gap-3 px-3.5 py-2.5 no-underline hover:bg-[#EFE6D2]" style={{ color: INK }}>
                <Avatar p={p} size={44} ring={INK} />
                <span className="min-w-0 flex-1"><span className="block truncate font-bold">{p.display_name || p.username}</span><span className="block truncate font-shelf-mono text-[12px]" style={{ color: SOFT }}>@{p.username}</span></span>
                {p.relationship === "friends" ? (
                  <span className="inline-flex items-center gap-1 font-shelf-mono text-[11px] uppercase" style={{ color: TEAL }}>
                    <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12l5 5 9-10" /></svg>Friend
                  </span>
                ) : p.account_private ? (
                  <svg role="img" aria-label="Private account" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={INK} strokeWidth="2.2"><rect x="5" y="11" width="14" height="10" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                ) : p.match ? <span className="font-shelf-display text-[26px] leading-none">{p.match.percent}%</span> : null}
              </HubLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const COVER_BG: Record<string, [string, string]> = {
  show: ["#B8322A", "#fff"], movie: ["#C9A227", INK], game: ["#2A4FA0", "#fff"], song: [TEAL, "#fff"],
  album: ["#7A5C99", "#fff"], artist: ["#A8366B", "#fff"], channel: [CREAM, INK],
};

/** Something you both love, as a small cover: posters for shows, movies and games, squares for music,
 *  a circle for a channel. No picture: the title on the kind's color. The name shows on hover. */
function MiniCover({ x }: { x: { kind: string; title: string; image: string | null } }) {
  const square = ["song", "album", "artist", "channel"].includes(x.kind);
  const size = square ? "h-[52px] w-[52px]" : "h-[64px] w-[43px]";
  const round = x.kind === "channel" ? "rounded-full" : "";
  const [bg, fg] = COVER_BG[x.kind] ?? [MUSTARD, INK];
  return (
    <li title={x.title} className={`${size} ${round} shrink-0 overflow-hidden border-2`} style={{ borderColor: INK, background: bg }}>
      {x.image ? <img src={x.image} alt={x.title} loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        : <span className="flex h-full w-full items-end p-1 font-shelf-display text-[10px] uppercase leading-[0.95]" style={{ color: fg }}>
            <span className="line-clamp-3">{x.title}</span>
          </span>}
    </li>
  );
}

function Matches({ data, loading }: { data?: ExploreData; loading: boolean }) {
  return (
    <section className="mt-14">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <H2>People with your taste</H2>
        <span className="font-shelf-mono text-[12px] uppercase" style={{ color: MUTED }}>From favorites and top picks they share</span>
      </div>
      {loading ? <p className="mt-4 text-[16px]" style={{ color: MUTED }}>Finding people…</p>
        : !data?.has_taste ? (
          <p className="mt-4 text-[17px]">Matches show up once your shelf has some apps. <HubLink to="/sources" className="shelf-focus font-bold text-[#E2A93B] underline underline-offset-4">Add an app</HubLink></p>
        ) : !data.matches.length ? <p className="mt-4 text-[17px]" style={{ color: "#C9C2B5" }}>No one with your taste yet. Check back as more people join.</p> : (
          <div className="mt-5 grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}>
            {data.matches.map((p) => (
              <article key={p.username} className="flex flex-col gap-3 border-2 p-4" style={{ background: CARD_BG, color: INK, borderColor: INK }}>
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1"><PersonChip p={p} /></div>
                  {p.match && <span className="shrink-0 text-right leading-none"><span className="block font-shelf-display text-[36px]">{p.match.percent}%</span><span className="block font-shelf-mono text-[10px] uppercase" style={{ color: SOFT }}>match</span></span>}
                </div>
                <div className="mt-auto flex items-end justify-between gap-3">
                  {p.match && p.match.both_love.length > 0 ? (
                    <div className="min-w-0">
                      <span className="mb-1.5 block font-shelf-mono text-[10px] uppercase" style={{ color: SOFT }}>You both love</span>
                      <ul className="m-0 flex list-none items-end gap-1.5 p-0">{p.match.both_love.slice(0, 3).map((x) => <MiniCover key={`${x.kind}-${x.title}`} x={x} />)}</ul>
                    </div>
                  ) : <span />}
                  <RelationButton username={p.username} relationship={p.relationship} small menu={false} />
                </div>
              </article>
            ))}
          </div>
        )}
    </section>
  );
}

function SameFavorite({ data }: { data: ExploreData }) {
  const [pick, setPick] = useState(0);
  const fav = data.same_favorite[Math.min(pick, data.same_favorite.length - 1)];
  return (
    <section className="mt-16">
      <H2>Same favorite as you</H2>
      <div role="group" aria-label="Your favorites" className="mt-4 flex flex-wrap gap-2">
        {data.same_favorite.map((f, i) => (
          <button key={`${f.kind}-${f.title}`} type="button" aria-pressed={i === pick} onClick={() => setPick(i)}
                  className="shelf-focus h-10 border-2 px-3.5 text-[14px]"
                  style={i === pick ? { borderColor: MUSTARD, background: MUSTARD, color: INK, fontWeight: 700 } : { borderColor: CREAM, color: CREAM, fontWeight: 500 }}>{f.title}</button>
        ))}
      </div>
      <p className="m-0 mt-3.5 font-shelf-mono text-[12px] uppercase" style={{ color: MUTED }}>
        {fav.count ? `${fav.count} ${fav.count === 1 ? "person" : "people"} put ${fav.title} on their top shelf` : `No one else has ${fav.title} on their top shelf yet`}
      </p>
      {fav.people.length > 0 && (
        <div className="mt-3.5 grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
          {fav.people.map((p) => (
            <div key={p.username} className="border-2 p-3" style={{ borderColor: "#3A3631" }}>
              <PersonChip p={p} dark sub={p.relationship === "friends" ? "friend" : p.match ? `${p.match.percent}% match` : undefined} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const GROUPS: [string, string][] = [["all", "All apps"], ["games", "Games"], ["music", "Music"], ["shows", "Shows"], ["youtube", "YouTube"]];

function Leaderboard() {
  const me = useMe();
  const [scope, setScope] = useState<"friends" | "everyone">("friends");
  const [group, setGroup] = useState("all");
  const q = useQuery<{ rows: LeaderRow[] }>({ queryKey: ["leaderboard", scope, group], queryFn: () => getJson(`/api/explore/leaderboard?scope=${scope}&group=${group}`) });
  const rows = q.data?.rows ?? [];
  const toggle = (on: boolean) => (on ? { background: INK, color: CARD_BG } : { background: "transparent", color: INK });
  return (
    <div className="min-w-0 flex-[999_1_520px] border-2" style={{ background: CARD_BG, color: INK, borderColor: INK }}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 px-5 py-3.5" style={{ background: MUSTARD, borderColor: INK }}>
        <h2 className="m-0 font-shelf-display text-[32px] font-normal uppercase leading-none">Leaderboard</h2>
        <div role="group" aria-label="Who's on it" className="flex border-2" style={{ borderColor: INK }}>
          {(["friends", "everyone"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)} className="shelf-focus h-[34px] px-3 font-shelf-mono text-[12px] uppercase" style={toggle(scope === s)}>{s === "friends" ? "Friends" : "Everyone"}</button>
          ))}
        </div>
      </div>
      {q.isLoading ? <p className="m-0 px-5 py-4 text-[15px]">Loading…</p> : !rows.length ? (
        <p className="m-0 px-5 py-4 text-[15px]" style={{ color: SOFT }}>
          {scope === "friends" ? "No hours to rank yet. Add friends, or apps to your shelf." : "No one has joined the Everyone leaderboard yet. You can join in Account → Privacy."}
        </p>
      ) : (
        <ol className="m-0 list-none px-5 pb-2 pt-1">
          {rows.slice(0, 20).map((r) => {
            const you = r.username === me.data?.user?.username;
            return (
              <li key={r.username} className="flex items-center gap-3.5 border-t py-3 first:border-t-0" style={{ borderColor: LINE, background: you ? "#EFE6D2" : undefined }}>
                <span className="w-8 font-shelf-display text-[28px] leading-none">{r.rank}</span>
                <HubLink to={`/@${r.username}`} className="shelf-focus flex min-w-0 flex-1 items-center gap-3 no-underline" style={{ color: INK }}>
                  <Avatar p={r} size={36} ring={INK} />
                  <span className="min-w-0"><span className="block truncate font-bold">{you ? "You" : `@${r.username}`}</span>{group === "all" && <span className="block font-shelf-mono text-[11px] uppercase" style={{ color: SOFT }}>{bindingOf(r.hours).name}</span>}</span>
                </HubLink>
                <span className="font-shelf-mono text-[14px]">{Math.round(r.hours).toLocaleString()} hrs</span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
        <span className="mr-1 font-shelf-mono text-[11px] uppercase" style={{ color: SOFT }}>Rank by</span>
        {GROUPS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)} className="shelf-focus h-8 border-2 px-2.5 text-[12px] font-medium" style={{ borderColor: INK, ...toggle(group === id) }}>{label}</button>
        ))}
      </div>
    </div>
  );
}

function NewShelves({ people }: { people: Person[] }) {
  return (
    <div className="min-w-0 flex-[1_1_300px] self-start border-2" style={{ background: CARD_BG, color: INK, borderColor: INK }}>
      <h2 className="m-0 border-b-2 px-5 py-3.5 font-shelf-display text-[32px] font-normal uppercase leading-none" style={{ background: TEAL, color: CREAM, borderColor: INK }}>New shelves</h2>
      {!people.length ? <p className="m-0 px-5 py-4 text-[15px]" style={{ color: SOFT }}>No new shelves yet.</p> : (
        <ul className="m-0 list-none px-5 pb-3 pt-1">
          {people.map((p) => <li key={p.username} className="border-t py-2.5 first:border-t-0" style={{ borderColor: LINE }}><PersonChip p={p} sub={personLine(p)} /></li>)}
        </ul>
      )}
    </div>
  );
}

// ================================================================== Friends

type Tab = "friends" | "incoming" | "outgoing";

export function FriendsPage() {
  const me = useMe();
  const signedIn = !!me.data?.user;
  const q = useFriends(signedIn);
  const [tab, setTab] = useState<Tab>("friends");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<"az" | "hours" | "new">("az");
  if (me.isLoading) return <Frame title="Friends"><div /></Frame>;
  const d = q.data;
  const tabs: [Tab, string, number][] = [["friends", "Your friends", d?.friends.length ?? 0], ["incoming", "Incoming requests", d?.incoming.length ?? 0], ["outgoing", "Outgoing requests", d?.outgoing.length ?? 0]];
  const needle = filter.trim().toLowerCase();
  const friends = (d?.friends ?? [])
    .filter((p) => `${p.username} ${p.display_name ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => sort === "hours" ? b.hours - a.hours : sort === "new" ? (b.since ?? 0) - (a.since ?? 0) : (a.display_name || a.username).localeCompare(b.display_name || b.username));

  return (
    <Frame title="Friends">
      <div className="mt-12 sm:mt-14"><H1>Friends</H1></div>
      {!signedIn ? <SignInFirst what="see your friends" /> : (
        <>
          <div role="tablist" aria-label="Friends" className="mt-7 flex flex-wrap gap-2">
            {tabs.map(([id, label, n]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                      className="shelf-focus h-11 border-2 px-[18px] font-shelf-display text-[22px] uppercase tracking-[0.04em]"
                      style={tab === id ? { borderColor: MUSTARD, background: MUSTARD, color: INK } : { borderColor: CREAM, color: CREAM }}>
                {label} · {n}
              </button>
            ))}
          </div>

          <section role="tabpanel" className="mt-5 border-2" style={{ background: CARD_BG, color: INK, borderColor: INK }}>
            {q.isLoading && <p className="m-0 px-5 py-4">Loading…</p>}
            {tab === "friends" && d && (
              <>
                {d.friends.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 px-5 py-4" style={{ borderColor: INK }}>
                    <label className="flex h-11 w-[300px] max-w-full items-center gap-2.5 border-2 px-3.5" style={{ borderColor: INK }}>
                      <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={INK} strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                      <span className="sr-only">Find a friend</span>
                      <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a friend" className="min-w-0 flex-1 border-0 bg-transparent text-[15px] outline-none" />
                    </label>
                    <label className="flex items-center gap-2 font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>Sort
                      <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="shelf-focus h-11 border-2 px-2.5 font-shelf-sans text-[14px] font-medium normal-case" style={{ borderColor: INK, background: CARD_BG, color: INK }}>
                        <option value="az">A to Z</option>
                        <option value="hours">Most hours</option>
                        <option value="new">Newest friends</option>
                      </select>
                    </label>
                  </div>
                )}
                <List empty={d.friends.length ? "No friend by that name." : "No friends yet. Find people in Explore."} people={friends}
                      right={(p) => <HubLink to={`/@${p.username}`} className="shelf-focus inline-flex h-10 items-center border-2 px-4 text-[14px] font-bold no-underline" style={{ borderColor: INK, color: INK }}>View profile</HubLink>} />
              </>
            )}
            {tab === "incoming" && d && <List empty="No requests waiting." people={d.incoming} sub={(p) => (p.match ? `${p.match.percent}% taste match` : p.account_private ? "private account" : undefined)}
                                               right={(p) => <RelationButton username={p.username} relationship="incoming" small />} />}
            {tab === "outgoing" && d && <List empty="You haven't sent any requests." people={d.outgoing} sub={(p) => (p.sent_at ? `sent ${ago(p.sent_at)}` : undefined)}
                                               right={(p) => <RelationButton username={p.username} relationship="outgoing" small />} />}
          </section>
          {tab === "friends" && <HubLink to="/explore" className="shelf-focus mt-6 inline-flex h-12 items-center px-5 font-bold no-underline" style={{ background: MUSTARD, color: INK }}>Find people in Explore</HubLink>}
        </>
      )}
    </Frame>
  );
}

function List({ people, empty, right, sub }: { people: Person[]; empty: string; right: (p: Person) => React.ReactNode; sub?: (p: Person) => string | undefined }) {
  if (!people.length) return <p className="m-0 px-5 py-5 text-[16px]" style={{ color: SOFT }}>{empty}</p>;
  return (
    <ul className="m-0 list-none px-5">
      {people.map((p) => (
        <li key={p.username} className="flex flex-wrap items-center gap-4 border-t py-3.5 first:border-t-0" style={{ borderColor: LINE }}>
          <div className="min-w-0 flex-[1_1_240px]"><PersonChip p={p} sub={sub ? sub(p) : personLine(p)} /></div>
          {right(p)}
        </li>
      ))}
    </ul>
  );
}

function ago(t: number): string {
  const d = Math.floor((Date.now() / 1000 - t) / 86400);
  return d < 1 ? "today" : d === 1 ? "yesterday" : d < 7 ? `${d} days ago` : d < 14 ? "last week" : `${Math.floor(d / 7)} weeks ago`;
}
