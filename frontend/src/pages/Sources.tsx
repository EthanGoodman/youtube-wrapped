/* Add an app: the shelf's own back room. Every app is a book jacket in its spine color; pick one and its card
   opens below: how to get the data (the service's own page, step by step), and the slot to drop the file in.
   Same look as the shelf (near-black, cream, Bebas + DM Mono), with the card on cream paper like the stats pages. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { answerImport, ApiError, cancelSourceJob, signInUrl, signOutSource, DataSource, deleteSource, Job, PlatformSummary, runSourceStep, sendJson, setSyncPaused, uploadSource,
  usePlatforms, useSources } from "../api";
import { compact, date, num } from "../format";
import { HubLink } from "../platform";
import { useMe } from "../account/AccountPages";
import { MainNav } from "../social/parts";
import { useHiddenApps } from "../components/shelf/hidden";
import { WhoseLine, WhoseModal } from "../sources/Whose";
import { shelfColors } from "../themes";
import { headline } from "../components/shelf/Spine";
import { GROUPS, GUIDES, Guide, REQUEST_ONLY, SHELF_GROUP } from "../sources/guides";

const INK = "#1A1714";
const PAPER = "#F4EEE3";
const CREAM = "#EDE7DC";
const SOFT = "#A39B8D";
const RULE = "#5C554B";
const MUSTARD = "#E2A93B";
const RED = "#B8322A";

const STEP_LABEL: Record<Job["step"], string> = {
  ingest: "Importing", build: "Rebuilding", enrich: "Looking up details", fetch: "Fetching history", sync: "Syncing",
};

function every(s: number): string {
  return s >= 86400 ? `${Math.round(s / 86400)} day${s >= 172800 ? "s" : ""}` : s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 60)} min`;
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  return date(iso.slice(0, 10));
}

/** One entry on the page: an app that can import (a source) or one still coming (a planned platform). */
interface Entry { id: string; name: string; group: string; source?: DataSource; planned?: PlatformSummary; platform?: PlatformSummary }

/** The only keys a person ever enters: their own sign-ins. Everything else (TMDB, YouTube, Steam, Last.fm keys)
 *  is the site's own setting and never shown. */
const PERSONAL_SIGN_INS = new Set(["CRUNCHYROLL_ETP_RT", "PSN_NPSSO", "EPIC_AUTH_CODE"]);

/** The guide for an app; with no steps of its own, the connector's steps. */
function guideFor(id: string, steps: string[]): Guide {
  const g = GUIDES[id];
  return g ? { ...g, steps: g.steps.length ? g.steps : steps } : { steps };
}


export function Sources() {
  const { hidden, show } = useHiddenApps();
  const q = useSources();
  const platforms = usePlatforms().data ?? [];
  const qc = useQueryClient();
  const running = useRef<Set<string>>(new Set());
  const [params, setParams] = useSearchParams();
  const picked = params.get("add");
  const [group, setGroup] = useState<string>("All");
  const cardRef = useRef<HTMLDivElement>(null);

  // when a job finishes, everything that reads that platform's data is stale
  useEffect(() => {
    const now = new Set((q.data?.sources ?? []).filter((s) => s.job?.state === "running").map((s) => s.id));
    const finished = [...running.current].some((id) => !now.has(id));
    running.current = now;
    if (finished) qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "sources" });
  }, [q.data, qc]);

  const byId = Object.fromEntries(platforms.map((p) => [p.id, p]));
  const entries: Entry[] = [
    ...(q.data?.sources ?? []).map((s) => (REQUEST_ONLY.has(s.id) && byId[s.id]
      ? { id: s.id, name: s.name, group: SHELF_GROUP[s.id] ?? groupOf(s.family), planned: byId[s.id], platform: byId[s.id] }
      : { id: s.id, name: s.name, group: SHELF_GROUP[s.id] ?? groupOf(s.family), source: s, platform: byId[s.id] })),
    ...platforms.filter((p) => !p.implemented && p.shelf !== false)
      .map((p) => ({ id: p.id, name: p.name, group: SHELF_GROUP[p.id] ?? groupOf(p.family ?? ""), planned: p, platform: p })),
  ];
  // on your shelf first, then apps to add, then coming soon; each by the hub's order
  const rank = (e: Entry) => (hasData(e) ? 0 : e.source ? 1 : 2);
  entries.sort((a, b) => rank(a) - rank(b));
  const colors = shelfColors(entries.map((e) => e.id));
  const shown = entries.filter((e) => group === "All" || e.group === group);
  const current = entries.find((e) => e.id === picked);
  const onShelf = entries.filter(hasData).length;

  const pick = (id: string) => {
    setParams(id === picked ? {} : { add: id }, { replace: true });
  };
  useEffect(() => {
    if (current) cardRef.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="min-h-screen bg-[#141312] font-shelf-sans text-[#EDE7DC]">
      <div className="shelf-page mx-auto max-w-[1344px] px-4 pb-16 pt-8 sm:px-6 lg:px-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <HubLink to="/" className="shelf-focus font-shelf-display text-[30px] uppercase leading-none tracking-[0.06em] text-[#EDE7DC] no-underline">
            My Media Shelf
          </HubLink>
          <MainNav />
        </header>

        <section className="mt-10 flex flex-wrap items-end justify-between gap-x-12 gap-y-6 sm:mt-14">
          <h1 className="m-0 font-shelf-display font-normal uppercase leading-[0.85]" style={{ fontSize: "clamp(64px, min(9.6vw, 15vh), 140px)" }}>
            Add an app
          </h1>
          <p className="m-0 max-w-[420px] text-[18px] leading-normal text-[#C9C2B5]">
            Every app will hand you your own history if you ask. Ask, wait for the email, drop the file here.
            {q.data ? ` ${onShelf} of ${entries.length} on your shelf.` : ""}
          </p>
        </section>


        <div className="mt-12 flex flex-wrap items-center gap-2" role="group" aria-label="Show">
          {["All", ...GROUPS.filter((g) => entries.some((e) => e.group === g))].map((g) => (
            <button key={g} type="button" onClick={() => setGroup(g)} aria-pressed={group === g}
                    className={`shelf-focus h-10 border-2 px-4 font-shelf-display text-[20px] uppercase leading-none tracking-[0.04em] ${
                      group === g ? "border-[#EDE7DC] bg-[#EDE7DC] text-[#141312]" : "border-[#5C554B] text-[#EDE7DC] hover:border-[#EDE7DC]"}`}>
              {g}
            </button>
          ))}
        </div>

        {q.error && <p className="mt-8 text-[18px]">Couldn't reach the app's server: {q.error.message}</p>}

        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {shown.map((e) => (
            <Jacket key={e.id} e={e} color={colors[e.id]} on={e.id === picked} onPick={() => pick(e.id)} hidden={hidden.has(e.id)} />
          ))}
          {q.isLoading && Array.from({ length: 5 }, (_, i) => <div key={i} className="h-[220px] border-2 border-dashed border-[#2C2925]" />)}
        </div>

        <div ref={cardRef} className="scroll-mt-6">
          {current && hidden.has(current.id) && !hasData(current) && (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-2 border-dashed border-[#5C554B] px-5 py-3">
              <span className="text-[16px]">{current.name} is hidden from your shelf.</span>
              <button type="button" onClick={() => show(current.id)} className="shelf-focus h-10 bg-[#EDE7DC] px-4 text-[15px] font-bold text-[#141312] hover:bg-white">Show on shelf</button>
            </div>
          )}
          {current && (current.source
            ? <SourceCard key={current.id} s={current.source} shelf={current.platform} keychain={q.data?.keychain ?? "your OS keychain"} developer={!!q.data?.developer} color={colors[current.id]} onClose={() => pick(current.id)} />
            : <PlannedCard key={current.id} p={current.planned!} color={colors[current.id]} onClose={() => pick(current.id)} />)}
        </div>

      </div>
    </div>
  );
}

function groupOf(family: string): string {
  return family === "music" ? "Listen" : family === "games" ? "Play" : family === "social" ? "Social" : "Watch";
}

/** On the shelf: by its source's rows, or by the shelf's own count (games keep theirs in other tables). */
const hasData = (e: Entry) => !!(e.source?.status.has_data || e.platform?.has_data);

/** An app as a book jacket: its spine color, its name, and where it stands. */
function Jacket({ e, color, on, onPick, hidden = false }: { e: Entry; color: { bg: string; fg: string }; on: boolean; onPick: () => void; hidden?: boolean }) {
  const has = hasData(e);
  const soon = !e.source && !has;
  const status = has && e.platform ? headline(e.platform) : has ? `${compact(e.source!.status.rows)} entries`
    : hidden ? "Hidden from your shelf" : soon ? "Coming soon" : "Not added";
  return (
    <button type="button" onClick={onPick} aria-expanded={on} aria-controls={`card-${e.id}`}
            className={`shelf-focus shelf-lift group relative flex h-[200px] flex-col [container-type:inline-size] justify-between overflow-hidden p-4 text-left sm:h-[220px] ${on ? "-translate-y-2" : ""}`}
            style={soon
              ? { border: `2px dashed ${RULE}`, color: SOFT, background: "transparent" }
              : { background: color.bg, color: color.fg, outline: on ? `3px solid ${CREAM}` : undefined, outlineOffset: 4 }}>
      <span className="flex items-start justify-between gap-2 font-shelf-mono text-[11px] uppercase tracking-[0.06em] opacity-85">
        <span className="hidden sm:inline">{e.group}</span>
      </span>
      {/* as big as fits: Bebas letters are about 0.4em wide */}
      <span className="font-shelf-display uppercase leading-[0.9]"
            style={{ fontSize: `min(48px, calc((100cqw - 2rem) / ${(Math.max(...e.name.split(" ").map((w) => w.length)) * 0.4).toFixed(2)}))` }}>
        {e.name}
      </span>
      <span className="flex items-end justify-between gap-2">
        <span className="font-shelf-mono text-[12px] uppercase leading-tight">
          {has && <span className="block opacity-75">On your shelf</span>}
          <span className="block">{status}</span>
        </span>
        <span aria-hidden className="font-shelf-display text-[28px] leading-none transition-transform group-hover:translate-x-0.5">
          {on ? "−" : "+"}
        </span>
      </span>
    </button>
  );
}

/** The opened card for an app: how to get the data on the left, the drop slot and everything else on the right. */
function SourceCard({ s, shelf, keychain, developer, color, onClose }: { s: DataSource; shelf?: PlatformSummary; keychain: string; developer: boolean; color: { bg: string; fg: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const running = s.job?.state === "running";
  const keysSet = s.secrets.every((x) => x.set);
  const refresh = () => qc.invalidateQueries({ queryKey: ["sources"] });
  const guide = guideFor(s.id, s.export_steps);
  const me = useMe();
  // the hosted site keeps history per account; the local Python app has no sign-in for this
  const mustSignIn = __ON_WORKER__ && me.data !== undefined && !me.data.user;

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
    refresh();
  }
  const upload = (files: File[]) => act(async () => {
    setProgress(0);
    try {
      await uploadSource(s.id, files, setProgress);
    } finally {
      setProgress(null);
    }
  });
  const run = (step: Job["step"]) => act(() => runSourceStep(s.id, step));

  return (
    <article id={`card-${s.id}`} aria-label={`Add ${s.name}`} className="mt-8 border-2" style={{ background: PAPER, color: INK, borderColor: INK }}>
      <CardHead name={s.name} color={color} onClose={onClose}
                line={s.status.has_data
                  ? `${num(s.status.rows)} entries · ${date(s.status.first_date)} – ${date(s.status.last_date)} · updated ${ago(s.status.built_at)}`
                  : shelf?.has_data ? `On your shelf · ${headline(shelf)}` : "Not on your shelf yet"} />
      <div className="grid gap-px lg:grid-cols-[1.15fr_1fr]" style={{ background: INK }}>
        <HowTo guide={guide} />

        <div className="flex flex-col gap-5 p-5 sm:p-7" style={{ background: PAPER }}>
          {s.sync && s.status.has_data && <SyncLine s={s} busy={running} developer={developer} onChange={refresh} onRun={() => run("sync")} />}
          {s.can.upload && (mustSignIn
            ? <SignInFirst name={s.name} />
            : <DropZone disabled={running || progress !== null} progress={progress} onFiles={upload} file={guide.file} multiple={guide.multiple} />)}
          {!__ON_WORKER__ && s.id === "prime_video" && <WhoseLine hasData={s.status.has_data} />}
          {s.id === "steam" && <SteamSignIn id={s.id} signedIn={!!s.secrets.find((x) => x.name === "STEAM_PROFILE")?.set} onChange={refresh}
                                             onSignedIn={() => { if (!s.status.has_data && !running) run("fetch"); }} />}
          {s.secrets.filter((sec) => PERSONAL_SIGN_INS.has(sec.name))
            .map((sec) => <SecretRow key={sec.name} sec={sec} keychain={keychain} onChange={refresh} />)}

          <div className="flex flex-wrap items-center gap-2">
            {s.can.fetch && (!s.status.has_data || !s.sync || developer) && (
              <Btn onClick={() => run("fetch")} disabled={running} primary>{s.status.has_data ? "Fetch again" : "Fetch history"}</Btn>
            )}
            {developer && s.can.upload && s.status.files > 0 && <Btn onClick={() => run("ingest")} disabled={running}>Import again</Btn>}
            {developer && s.can.enrich && s.status.has_data && (
              <Btn onClick={() => run("enrich")} disabled={running || !keysSet}
                   title={keysSet ? "Posters, runtimes and genres from public sources" : "Save the key first"}>Look up details</Btn>
            )}
            {(s.status.has_data || s.status.files > 0) && !confirm && (
              <button type="button" onClick={() => setConfirm(true)} disabled={running}
                      className="shelf-focus ml-auto font-shelf-mono text-[12px] uppercase tracking-[0.04em] underline underline-offset-4 disabled:opacity-40"
                      style={{ color: RED }}>
                Delete {s.name} data
              </button>
            )}
          </div>

          {confirm && (
            <Confirm
              text={<>Delete all {s.name} data? This removes its database, everything in <code>{s.folder}</code> (your
                exports and uploads){s.secrets.length ? " and its saved keys" : ""}. Your {s.name} stats are gone until you add the data again.</>}
              action={`Delete ${s.name} data`}
              onCancel={() => setConfirm(false)}
              onConfirm={() => act(async () => {
                await deleteSource(s.id);
                setConfirm(false);
                qc.invalidateQueries();
              })}
            />
          )}
          {error && <p role="alert" className="m-0 border-2 p-3 text-[15px]" style={{ borderColor: RED, color: RED }}>{error}</p>}
          {s.job && <JobPanel job={s.job} onCancel={() => act(() => cancelSourceJob(s.id))} onAnswer={(v) => act(() => answerImport(v))} />}
        </div>
      </div>
    </article>
  );
}

function PlannedCard({ p, color, onClose }: { p: PlatformSummary; color: { bg: string; fg: string }; onClose: () => void }) {
  const guide = guideFor(p.id, p.export_steps);
  return (
    <article id={`card-${p.id}`} aria-label={p.name} className="mt-8 border-2" style={{ background: PAPER, color: INK, borderColor: INK }}>
      <CardHead name={p.name} color={color} onClose={onClose}
                line={p.has_data ? `On your shelf · ${headline(p)}` : "Not read yet. Ask for your data now and add it once it can be read."} />
      <div className="grid gap-px lg:grid-cols-[1.15fr_1fr]" style={{ background: INK }}>
        <HowTo guide={guide} />
        <div className="flex flex-col justify-center gap-3 p-5 sm:p-7" style={{ background: PAPER }}>
          <div className="flex min-h-[180px] flex-col items-center justify-center border-2 border-dashed p-6 text-center" style={{ borderColor: "#B9AE9C", color: "#5C5348" }}>
            <span className="font-shelf-display text-[40px] uppercase leading-none">Slot reserved</span>
            <span className="mt-2 font-shelf-mono text-[12px] uppercase">Drop it here once {p.name} is supported</span>
          </div>
          {p.issue && (
            <a href={`https://github.com/EthanGoodman/youtube-wrapped/issues/${p.issue}`} target="_blank" rel="noreferrer noopener"
               className="shelf-focus font-shelf-mono text-[12px] uppercase underline underline-offset-4" style={{ color: INK }}>
              Follow progress (#{p.issue}) ↗
            </a>
          )}
        </div>
      </div>
    </article>
  );
}

function CardHead({ name, color, line, onClose }: { name: string; color: { bg: string; fg: string }; line: string; onClose: () => void }) {
  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b-2 p-5 sm:px-7" style={{ borderColor: INK }}>
      <span aria-hidden className="h-14 w-4 shrink-0" style={{ background: color.bg, boxShadow: `inset 0 0 0 2px ${INK}` }} />
      <div className="min-w-0 flex-1">
        <h2 className="m-0 font-shelf-display text-[52px] font-normal uppercase leading-[0.9] sm:text-[64px]">{name}</h2>
        <p className="m-0 mt-1 font-shelf-mono text-[12px] uppercase tracking-[0.04em]" style={{ color: "#5C5348" }}>{line}</p>
      </div>
      <button type="button" onClick={onClose} aria-label="Close"
              className="shelf-focus h-10 w-10 border-2 font-shelf-display text-[26px] leading-none hover:bg-[#1A1714] hover:text-[#F4EEE3]" style={{ borderColor: INK }}>
        ×
      </button>
    </header>
  );
}

function HowTo({ guide }: { guide: Guide }) {
  return (
    <section className="p-5 sm:p-7" style={{ background: PAPER }} aria-label="How to get your data">
      {guide.link && (
        <a href={guide.link.href} target="_blank" rel="noreferrer noopener"
           className="shelf-focus inline-flex h-12 items-center gap-3 px-5 text-[16px] font-bold no-underline hover:opacity-90"
           style={{ background: INK, color: PAPER }}>
          {guide.link.label} <span aria-hidden>↗</span>
        </a>
      )}
      <ol className={`m-0 list-none space-y-3 p-0 ${guide.link ? "mt-6" : ""}`}>
        {guide.steps.map((step, i) => (
          <li key={step} className="flex gap-3 text-[16px] leading-snug">
            <span className="w-5 shrink-0 pt-0.5 font-shelf-mono text-[13px]" style={{ color: "#8A8070" }}>{i + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      {guide.notes?.map((n) => <p key={n} className="m-0 mt-5 text-[14px] leading-snug" style={{ color: "#5C5348" }}>{n}</p>)}
      {guide.request && (
        <a href={guide.request.href} target="_blank" rel="noreferrer noopener"
           className="shelf-focus mt-5 inline-block text-[14px] font-semibold underline underline-offset-4" style={{ color: INK }}>
          {guide.request.label} ↗
        </a>
      )}
    </section>
  );
}

/** On the hosted site your history is saved to your account, so adding it starts with signing in. */
function SignInFirst({ name }: { name: string }) {
  return (
    <div className="flex min-h-[160px] flex-col items-center justify-center border-2 border-dashed p-6 text-center" style={{ borderColor: INK }}>
      <span className="font-shelf-display text-[40px] uppercase leading-[0.9]">Log in first</span>
      <span className="mt-3 max-w-sm text-[15px]">Your {name} history is saved to your account, so log in (or make one) to add it.</span>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <HubLink to="/login" className="shelf-focus inline-flex h-11 items-center px-5 text-[15px] font-bold no-underline" style={{ background: INK, color: PAPER }}>Log in</HubLink>
        <HubLink to="/signup" className="shelf-focus inline-flex h-11 items-center border-2 px-5 text-[15px] font-bold no-underline" style={{ borderColor: INK, color: INK }}>Make an account</HubLink>
      </div>
    </div>
  );
}

function DropZone({ disabled, progress, onFiles, file, multiple = false }: { disabled: boolean; progress: number | null; onFiles: (f: File[]) => void; file?: string; multiple?: boolean }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = [...e.dataTransfer.files].slice(0, multiple ? undefined : 1);
        if (files.length && !disabled) onFiles(files);
      }}
      className={`flex min-h-[160px] flex-col items-center justify-center border-2 border-dashed p-6 text-center transition-colors ${disabled ? "opacity-60" : ""}`}
      style={{ borderColor: INK, background: over ? MUSTARD : "transparent" }}>
      {progress !== null ? (
        <div className="w-full max-w-xs">
          <p className="m-0 font-shelf-display text-[40px] uppercase leading-none">{Math.round(progress * 100)}%</p>
          <div className="mt-3 h-3 border-2" style={{ borderColor: INK }}>
            <div className="h-full transition-[width]" style={{ width: `${progress * 100}%`, background: INK }} />
          </div>
          <p className="m-0 mt-2 font-shelf-mono text-[12px] uppercase">Uploading</p>
        </div>
      ) : (
        <>
          <span className="font-shelf-display text-[44px] uppercase leading-[0.9]">{over ? "Let go" : "Drop it here"}</span>
          <button type="button" onClick={() => input.current?.click()} disabled={disabled}
                  className="shelf-focus mt-3 text-[15px] font-semibold underline underline-offset-4">
            {multiple ? "or choose files" : "or choose a file"}
          </button>
          <span className="mt-3 font-shelf-mono text-[12px] uppercase" style={{ color: "#5C5348" }}>
            {file ? `Drop ${file}, as downloaded` : "The .zip, .json or .csv exactly as downloaded"}
          </span>
          <input ref={input} type="file" accept=".zip,.json,.csv,.js" multiple={multiple} className="hidden"
                 onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) onFiles(files); }} />
        </>
      )}
    </div>
  );
}

/** "Updated 17 minutes ago · Update now": the app re-checks on its own; Pause is a developer control. */
function SyncLine({ s, busy, developer, onChange, onRun }: { s: DataSource; busy: boolean; developer: boolean; onChange: () => void; onRun: () => void }) {
  const sync = s.sync!;
  const toggle = async () => {
    await setSyncPaused(s.id, !(sync.paused || sync.auto_paused));
    onChange();
  };
  const stopped = sync.paused || sync.auto_paused;
  const state = sync.auto_paused ? "Updates stopped (they kept failing)" : sync.paused ? "Updates paused"
    : busy ? "Updating…" : sync.last_ok ? `Updated ${ago(new Date(sync.last_ok * 1000).toISOString())}` : `Updates every ${every(sync.every)}`;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
        <span className="font-semibold" style={{ color: sync.auto_paused ? RED : INK }}>{state}</span>
        <span className="ml-auto flex gap-4 font-shelf-mono text-[12px] uppercase">
          {!stopped && <button type="button" onClick={onRun} disabled={busy} className="shelf-focus underline underline-offset-4 disabled:opacity-40">Update now</button>}
          {(developer || stopped) && <button type="button" onClick={toggle} className="shelf-focus underline underline-offset-4">{stopped ? "Resume" : "Pause"}</button>}
        </span>
      </div>
      {sync.last_error && <p className="m-0 mt-1 text-[14px]" style={{ color: RED }}>{sync.last_error}</p>}
    </div>
  );
}

/** Steam's own sign-in instead of an API key and a profile link. */
function SteamSignIn({ id, signedIn, onChange, onSignedIn }: { id: string; signedIn: boolean; onChange: () => void; onSignedIn: () => void }) {
  const [params, setParams] = useSearchParams();
  const result = params.get("steam");
  // just back from Steam's sign-in: fetch the library right away (once)
  const started = useRef(false);
  useEffect(() => {
    if (result !== "ok" || !signedIn || started.current) return;
    started.current = true;
    onSignedIn();
    const next = new URLSearchParams(params);
    next.delete("steam");
    setParams(next, { replace: true });
  }, [result, signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  const said = result === "ok" ? null : result === "cancelled" ? "Steam sign-in was cancelled."
    : result === "expired" ? "That sign-in took too long. Try again."
    : result === "taken" ? "That Steam account is already linked to another account here." : result ? "Steam couldn't confirm that sign-in. Try again." : null;
  return (
    <div>
      {signedIn ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
          <span className="font-semibold" style={{ color: "#2E6B63" }}>✓ Signed in through Steam</span>
          <button type="button" onClick={async () => { await signOutSource(id); onChange(); }}
                  className="shelf-focus ml-auto font-shelf-mono text-[12px] uppercase underline underline-offset-4">Sign out</button>
        </div>
      ) : (
        <a href={signInUrl(id)} className="shelf-focus inline-flex h-12 items-center gap-2 px-5 text-[16px] font-bold no-underline hover:opacity-90"
           style={{ background: "#1B2838", color: "#FFFFFF" }}>
          Sign in through Steam
        </a>
      )}
      {said && <p role="alert" className="m-0 mt-2 text-[14px]" style={{ color: RED }}>{said}</p>}
    </div>
  );
}

function SecretRow({ sec, keychain, onChange }: { sec: DataSource["secrets"][number]; keychain: string; onChange: () => void }) {
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(!sec.set);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setEditing(!sec.set), [sec.set]);

  async function save() {
    setError(null);
    try {
      await sendJson("PUT", `/api/secrets/${sec.name}`, { value });
      setValue("");
      onChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  return (
    <div className="border-2 p-4" style={{ borderColor: INK }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[15px] font-bold">{sec.label}</span>
        {sec.set && (
          <span title={`Kept in ${keychain}`} className="px-2 py-0.5 font-shelf-mono text-[11px] uppercase" style={{ background: "#2E6B63", color: PAPER }}>
            Saved{sec.where === "environment / .env" ? " (.env)" : ""}
          </span>
        )}
        {sec.set && !editing && (
          <span className="ml-auto flex gap-4 font-shelf-mono text-[12px] uppercase">
            <button type="button" onClick={() => setEditing(true)} className="shelf-focus underline underline-offset-4">Replace</button>
            <button type="button" onClick={async () => { await sendJson("DELETE", `/api/secrets/${sec.name}`); onChange(); }}
                    className="shelf-focus underline underline-offset-4" style={{ color: RED }}>Remove</button>
          </span>
        )}
      </div>
      {editing && (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) save(); }}>
          <input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)}
                 placeholder="Paste it here" aria-label={sec.label}
                 className="shelf-focus h-11 min-w-0 flex-1 border-2 bg-[#FBF6EC] px-3 text-[15px] outline-none" style={{ borderColor: INK }} />
          <Btn type="submit" disabled={!value.trim()} primary>Save</Btn>
          {sec.set && <Btn type="button" onClick={() => setEditing(false)}>Cancel</Btn>}
        </form>
      )}
      {error && <p className="m-0 mt-1 text-[14px]" style={{ color: RED }}>{error}</p>}
    </div>
  );
}

function JobPanel({ job, onCancel, onAnswer }: { job: Job; onCancel: () => void; onAnswer: (value: string) => void }) {
  const [open, setOpen] = useState(job.state === "failed");
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [job.lines.length, open]);
  const head = {
    running: `${STEP_LABEL[job.step]}…`, done: `${STEP_LABEL[job.step]}: done`,
    failed: `${STEP_LABEL[job.step]}: didn't work`, cancelled: `${STEP_LABEL[job.step]}: cancelled`,
  }[job.state];
  const tone = job.state === "failed" ? RED : job.state === "done" ? "#2E6B63" : INK;
  const last = job.lines[job.lines.length - 1];
  return (
    <div aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
        <span className="font-semibold" style={{ color: tone }}>{job.state === "done" ? "✓ " : ""}{head}</span>
        <span className="ml-auto flex gap-4 font-shelf-mono text-[12px] uppercase">
          {job.state === "running" && (
            <button type="button" onClick={onCancel} disabled={job.cancelling} className="shelf-focus underline underline-offset-4 disabled:opacity-50">
              {job.cancelling ? "Stopping…" : "Cancel"}
            </button>
          )}
          {job.lines.length > 0 && (
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shelf-focus underline underline-offset-4">
              {open ? "Hide details" : "Details"}
            </button>
          )}
        </span>
      </div>
      {job.question && job.state === "running" && <QuestionPanel question={job.question} onAnswer={onAnswer} />}
      {job.error && <p className="m-0 mt-1 whitespace-pre-line text-[14px]" style={{ color: RED }}>{job.error}</p>}
      {!open && last && job.state === "running" && <p className="m-0 mt-1 truncate font-shelf-mono text-[12px]" style={{ color: "#5C5348" }}>{last}</p>}
      {open && job.lines.length > 0 && (
        <pre ref={box} className="m-0 mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-3 font-shelf-mono text-[12px] leading-relaxed" style={{ borderColor: tone }}>
          {job.lines.join("\n")}
        </pre>
      )}
    </div>
  );
}

/** What a running import needs the person to choose before it carries on. */
function QuestionPanel({ question, onAnswer }: { question: NonNullable<Job["question"]>; onAnswer: (value: string) => void }) {
  const [open, setOpen] = useState(true);
  if (question.kind === "profile") {
    return (
      <fieldset className="m-0 mt-3 border-2 p-4" style={{ borderColor: INK, background: MUSTARD }}>
        <legend className="px-1 text-[15px] font-semibold">{question.prompt}</legend>
        <div className="flex flex-wrap gap-2">
          {question.options.map((o) => <Btn key={o} type="button" onClick={() => onAnswer(o)}>{o}</Btn>)}
        </div>
      </fieldset>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 border-2 p-4" style={{ borderColor: INK, background: MUSTARD }}>
      <span className="flex-1 text-[15px] font-semibold">Amazon's file has everyone on the account. Pick what's yours to carry on.</span>
      <Btn type="button" onClick={() => setOpen(true)}>Choose what's yours</Btn>
      {open && <WhoseModal data={question} onSave={async (c) => onAnswer(JSON.stringify(c))} onClose={() => setOpen(false)} />}
    </div>
  );
}

function Confirm({ text, action, onConfirm, onCancel }: { text: React.ReactNode; action: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="alertdialog" aria-label={action}>
      <p className="m-0 text-[15px] leading-snug">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onConfirm} className="shelf-focus h-11 px-5 text-[15px] font-bold text-white hover:brightness-110" style={{ background: RED }}>
          {action}
        </button>
        <Btn type="button" onClick={onCancel}>Keep it</Btn>
      </div>
    </div>
  );
}

function Btn({ children, primary, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button type="button" {...rest}
            className="shelf-focus inline-flex h-11 items-center gap-2 border-2 px-5 text-[15px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            style={primary ? { background: INK, color: PAPER, borderColor: INK } : { background: "transparent", color: INK, borderColor: INK }}>
      {children}
    </button>
  );
}
