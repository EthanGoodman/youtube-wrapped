/* Add an app: the shelf's own back room. Every app is a book jacket in its spine color; pick one and its card
   opens below: how to get the data (the service's own page, step by step), and the slot to drop the file in.
   Same look as the shelf (near-black, cream, Bebas + DM Mono), with the card on cream paper like the stats pages. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ApiError, DataSource, Job, PlatformSummary, sendJson, uploadFile, usePlatforms, useSources } from "../api";
import { compact, date, num } from "../format";
import { HubLink } from "../platform";
import { shelfColors } from "../themes";
import { shortWait } from "../components/shelf/scale";
import { headline } from "../components/shelf/Spine";
import { GROUPS, GUIDES, Guide, SHELF_GROUP } from "../sources/guides";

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

function until(epochS: number): string {
  const s = epochS - Date.now() / 1000;
  return s < 60 ? "in under a minute" : `in ${every(s)}`;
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

function methodOf(e: Entry): string {
  const s = e.source;
  if (!s) return "Coming soon";
  if (!s.official) return "Unofficial";
  return s.auth === "file" ? "Download your data" : s.auth === "api_key" ? "Official API" : s.auth === "oauth" ? "Sign in" : "Official";
}

function waitOf(e: Entry): string {
  const own = GUIDES[e.id]?.wait;
  if (own) return own;
  const w = shortWait(e.source?.export_wait ?? e.planned?.export_wait);
  return !w ? "" : w === "instant" ? "Ready right away" : `Takes ${w}`;
}

export function Sources() {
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
    ...(q.data?.sources ?? []).map((s) => ({ id: s.id, name: s.name, group: SHELF_GROUP[s.id] ?? groupOf(s.family), source: s, platform: byId[s.id] })),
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
          <HubLink to="/" className="shelf-focus text-[15px] font-medium text-[#EDE7DC] underline underline-offset-4">Back to the shelf</HubLink>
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

        <ol className="mt-10 grid list-none grid-cols-1 gap-px bg-[#5C554B] p-0 sm:grid-cols-3" aria-label="How it works">
          {[["01", "Ask", "Request your history on the app's own site."],
            ["02", "Wait", "Minutes for some, up to a month for others."],
            ["03", "Drop", "Drop the file here. It stays on this computer."]].map(([n, t, d]) => (
            <li key={n} className="flex items-baseline gap-4 bg-[#141312] py-4 pr-4 sm:py-5 sm:pl-8 sm:first:pl-0">
              <span className="font-shelf-mono text-[13px]" style={{ color: MUSTARD }}>{n}</span>
              <span>
                <span className="block font-shelf-display text-[34px] uppercase leading-none">{t}</span>
                <span className="mt-1 block text-[15px] text-[#C9C2B5]">{d}</span>
              </span>
            </li>
          ))}
        </ol>

        <div className="mt-12 flex flex-wrap items-center gap-2" role="group" aria-label="Show">
          {["All", ...GROUPS].map((g) => (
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
            <Jacket key={e.id} e={e} color={colors[e.id]} on={e.id === picked} onPick={() => pick(e.id)} />
          ))}
          {q.isLoading && Array.from({ length: 5 }, (_, i) => <div key={i} className="h-[220px] border-2 border-dashed border-[#2C2925]" />)}
        </div>

        <div ref={cardRef} className="scroll-mt-6">
          {current && (current.source
            ? <SourceCard key={current.id} s={current.source} shelf={current.platform} keychain={q.data?.keychain ?? "your OS keychain"} color={colors[current.id]} onClose={() => pick(current.id)} />
            : <PlannedCard key={current.id} p={current.planned!} color={colors[current.id]} onClose={() => pick(current.id)} />)}
        </div>

        {q.data && <DeleteEverything />}
        <footer className="mt-10 font-shelf-mono text-[12px] uppercase tracking-[0.04em] text-[#A39B8D]">
          Made on this computer from files you exported. Not affiliated with any of the apps above.
        </footer>
      </div>
    </div>
  );
}

function groupOf(family: string): string {
  return family === "music" ? "Listen" : family === "games" ? "Play" : family === "social" ? "Social" : "Watch";
}

/** On the shelf: by its source's rows, or by the shelf's own count (games keep theirs in other tables). */
const hasData = (e: Entry) => !!(e.source?.status.has_data || (e.source && e.platform?.has_data));

/** An app as a book jacket: its spine color, its name, and where it stands. */
function Jacket({ e, color, on, onPick }: { e: Entry; color: { bg: string; fg: string }; on: boolean; onPick: () => void }) {
  const has = hasData(e);
  const soon = !e.source;
  const status = has && e.platform ? headline(e.platform) : has ? `${compact(e.source!.status.rows)} entries` : waitOf(e) || (soon ? "Coming soon" : "Not added");
  return (
    <button type="button" onClick={onPick} aria-expanded={on} aria-controls={`card-${e.id}`}
            className={`shelf-focus shelf-lift group relative flex h-[200px] flex-col [container-type:inline-size] justify-between overflow-hidden p-4 text-left sm:h-[220px] ${on ? "-translate-y-2" : ""}`}
            style={soon
              ? { border: `2px dashed ${RULE}`, color: SOFT, background: "transparent" }
              : { background: color.bg, color: color.fg, outline: on ? `3px solid ${CREAM}` : undefined, outlineOffset: 4 }}>
      <span className="flex items-start justify-between gap-2 font-shelf-mono text-[11px] uppercase tracking-[0.06em] opacity-85">
        <span className="hidden sm:inline">{e.group}</span>
        <span>{methodOf(e)}</span>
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
          {on ? "−" : has ? "↻" : "+"}
        </span>
      </span>
    </button>
  );
}

/** The opened card for an app: how to get the data on the left, the drop slot and everything else on the right. */
function SourceCard({ s, shelf, keychain, color, onClose }: { s: DataSource; shelf?: PlatformSummary; keychain: string; color: { bg: string; fg: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const running = s.job?.state === "running";
  const keysSet = s.secrets.every((x) => x.set);
  const refresh = () => qc.invalidateQueries({ queryKey: ["sources"] });
  const guide: Guide = GUIDES[s.id] ?? { steps: s.export_steps };

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
    refresh();
  }
  const upload = (file: File) => act(async () => {
    setProgress(0);
    try {
      await uploadFile(`/api/sources/${s.id}/upload`, file, setProgress);
    } finally {
      setProgress(null);
    }
  });
  const run = (step: Job["step"]) => act(() => sendJson("POST", `/api/sources/${s.id}/run/${step}`));

  return (
    <article id={`card-${s.id}`} aria-label={`Add ${s.name}`} className="mt-8 border-2" style={{ background: PAPER, color: INK, borderColor: INK }}>
      <CardHead name={s.name} color={color} onClose={onClose}
                tags={[methodOf({ id: s.id, name: s.name, group: "", source: s }), waitOf({ id: s.id, name: s.name, group: "", source: s })].filter(Boolean)}
                line={s.status.has_data
                  ? `${num(s.status.rows)} entries · ${date(s.status.first_date)} – ${date(s.status.last_date)} · updated ${ago(s.status.built_at)}`
                  : shelf?.has_data ? `On your shelf · ${headline(shelf)}` : "Not on your shelf yet"} />
      <div className="grid gap-px lg:grid-cols-[1.15fr_1fr]" style={{ background: INK }}>
        <HowTo guide={guide} official={s.official} />

        <div className="flex flex-col gap-5 p-5 sm:p-7" style={{ background: PAPER }}>
          {s.sync && <SyncLine s={s} busy={running} onChange={refresh} onRun={() => run("sync")} />}
          {s.can.upload && <DropZone disabled={running || progress !== null} progress={progress} onFile={upload} file={guide.file} />}
          {s.secrets.map((sec) => <SecretRow key={sec.name} sec={sec} keychain={keychain} onChange={refresh} />)}

          <div className="flex flex-wrap items-center gap-2">
            {s.can.fetch && (
              <Btn onClick={() => run("fetch")} disabled={running} primary>{s.status.has_data ? "Fetch again" : "Fetch history"}</Btn>
            )}
            {s.can.upload && s.status.files > 0 && <Btn onClick={() => run("ingest")} disabled={running}>Import again</Btn>}
            {s.can.enrich && s.status.has_data && (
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
                await sendJson("DELETE", `/api/sources/${s.id}`);
                setConfirm(false);
                qc.invalidateQueries();
              })}
            />
          )}
          {error && <p role="alert" className="m-0 border-2 p-3 text-[15px]" style={{ borderColor: RED, color: RED }}>{error}</p>}
          {s.job && <JobPanel job={s.job} onCancel={() => act(() => sendJson("POST", `/api/sources/${s.id}/cancel`))} />}
        </div>
      </div>
    </article>
  );
}

function PlannedCard({ p, color, onClose }: { p: PlatformSummary; color: { bg: string; fg: string }; onClose: () => void }) {
  const guide: Guide = GUIDES[p.id] ?? { steps: p.export_steps };
  return (
    <article id={`card-${p.id}`} aria-label={p.name} className="mt-8 border-2" style={{ background: PAPER, color: INK, borderColor: INK }}>
      <CardHead name={p.name} color={color} onClose={onClose} tags={["Coming soon", waitOf({ id: p.id, name: p.name, group: "", planned: p })].filter(Boolean)}
                line="Not supported yet. Exports can take a while, so you can ask for yours now and add it when it lands." />
      <div className="grid gap-px lg:grid-cols-[1.15fr_1fr]" style={{ background: INK }}>
        <HowTo guide={guide} official />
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

function CardHead({ name, color, tags, line, onClose }: { name: string; color: { bg: string; fg: string }; tags: string[]; line: string; onClose: () => void }) {
  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b-2 p-5 sm:px-7" style={{ borderColor: INK }}>
      <span aria-hidden className="h-14 w-4 shrink-0" style={{ background: color.bg, boxShadow: `inset 0 0 0 2px ${INK}` }} />
      <div className="min-w-0 flex-1">
        <h2 className="m-0 font-shelf-display text-[52px] font-normal uppercase leading-[0.9] sm:text-[64px]">{name}</h2>
        <p className="m-0 mt-1 font-shelf-mono text-[12px] uppercase tracking-[0.04em]" style={{ color: "#5C5348" }}>{line}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tags.map((t) => (
          <span key={t} className="border-2 px-2.5 py-1 font-shelf-mono text-[12px] uppercase leading-none" style={{ borderColor: INK }}>{t}</span>
        ))}
      </div>
      <button type="button" onClick={onClose} aria-label="Close"
              className="shelf-focus h-10 w-10 border-2 font-shelf-display text-[26px] leading-none hover:bg-[#1A1714] hover:text-[#F4EEE3]" style={{ borderColor: INK }}>
        ×
      </button>
    </header>
  );
}

function HowTo({ guide, official }: { guide: Guide; official: boolean }) {
  return (
    <section className="p-5 sm:p-7" style={{ background: PAPER }} aria-label="How to get your data">
      <h3 className="m-0 font-shelf-mono text-[12px] font-normal uppercase tracking-[0.06em]" style={{ color: "#5C5348" }}>Get your history</h3>
      {guide.link && (
        <a href={guide.link.href} target="_blank" rel="noreferrer noopener"
           className="shelf-focus mt-4 inline-flex h-12 items-center gap-3 px-5 text-[16px] font-bold no-underline hover:opacity-90"
           style={{ background: INK, color: PAPER }}>
          {guide.link.label} <span aria-hidden>↗</span>
        </a>
      )}
      <ol className="m-0 mt-5 list-none p-0">
        {guide.steps.map((step, i) => (
          <li key={step} className="flex gap-4 border-t py-3 first:border-t-0" style={{ borderColor: "#D9CFBC" }}>
            <span className="w-9 shrink-0 font-shelf-display text-[30px] leading-none" >{String(i + 1).padStart(2, "0")}</span>
            <span className="pt-0.5 text-[16px] leading-snug">{step}</span>
          </li>
        ))}
      </ol>
      {guide.pick && guide.pick.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="font-shelf-mono text-[12px] uppercase" style={{ color: "#5C5348" }}>Pick</span>
          {guide.pick.map((p) => (
            <span key={p} className="px-2.5 py-1 font-shelf-mono text-[12px] uppercase" style={{ background: MUSTARD, color: INK }}>{p}</span>
          ))}
        </div>
      )}
      {guide.heads && guide.heads.length > 0 && (
        <div className="mt-6 border-2 p-4" style={{ borderColor: INK, background: "#FBF6EC" }}>
          <h4 className="m-0 font-shelf-display text-[24px] font-normal uppercase leading-none">Heads up</h4>
          <ul className="m-0 mt-2 list-none space-y-1.5 p-0">
            {guide.heads.map((h) => (
              <li key={h} className="flex gap-2 text-[15px] leading-snug"><span aria-hidden style={{ color: RED }}>■</span>{h}</li>
            ))}
          </ul>
        </div>
      )}
      {!official && (
        <p className="m-0 mt-4 font-shelf-mono text-[12px] uppercase leading-relaxed" style={{ color: "#5C5348" }}>
          This app has no download of its own, so this reads your history from its website with your sign-in.
        </p>
      )}
    </section>
  );
}

function DropZone({ disabled, progress, onFile, file }: { disabled: boolean; progress: number | null; onFile: (f: File) => void; file?: string }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f && !disabled) onFile(f);
      }}
      className={`flex min-h-[200px] flex-col items-center justify-center border-2 border-dashed p-6 text-center transition-colors ${disabled ? "opacity-60" : ""}`}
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
            or choose a file
          </button>
          <span className="mt-3 font-shelf-mono text-[12px] uppercase" style={{ color: "#5C5348" }}>
            {file ? `Drop ${file}, as downloaded` : "The .zip, .json or .csv exactly as downloaded"}
          </span>
          <input ref={input} type="file" accept=".zip,.json,.csv,.js" className="hidden"
                 onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
        </>
      )}
    </div>
  );
}

function SyncLine({ s, busy, onChange, onRun }: { s: DataSource; busy: boolean; onChange: () => void; onRun: () => void }) {
  const sync = s.sync!;
  const toggle = async () => {
    await sendJson("POST", `/api/sources/${s.id}/sync/${sync.paused || sync.auto_paused ? "resume" : "pause"}`);
    onChange();
  };
  const stopped = sync.paused || sync.auto_paused;
  return (
    <div className="border-2 p-4" style={{ borderColor: sync.auto_paused ? RED : INK }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-shelf-display text-[24px] uppercase leading-none" style={{ color: sync.auto_paused ? RED : INK }}>
          {sync.auto_paused ? `Paused after ${sync.failures} failed syncs` : sync.paused ? "Syncing paused"
            : busy ? "Syncing…" : `Syncs every ${every(sync.every)}`}
        </span>
        <span className="ml-auto flex gap-4 font-shelf-mono text-[12px] uppercase">
          {!stopped && <button type="button" onClick={onRun} disabled={busy} className="shelf-focus underline underline-offset-4 disabled:opacity-40">Sync now</button>}
          <button type="button" onClick={toggle} className="shelf-focus underline underline-offset-4">{stopped ? "Resume" : "Pause"}</button>
        </span>
      </div>
      <p className="m-0 mt-1.5 font-shelf-mono text-[12px] uppercase" style={{ color: "#5C5348" }}>
        {sync.last_ok && !sync.auto_paused ? `Last synced ${ago(new Date(sync.last_ok * 1000).toISOString())}` : ""}
        {!stopped && sync.next_due ? `${sync.last_ok ? " · " : ""}next ${until(sync.next_due)}` : ""}
      </p>
      {sync.last_error && <p className="m-0 mt-1 text-[14px]" style={{ color: RED }}>Last error: {sync.last_error}</p>}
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
          <span className="px-2 py-0.5 font-shelf-mono text-[11px] uppercase" style={{ background: "#2E6B63", color: PAPER }}>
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
      <p className="m-0 mt-2 font-shelf-mono text-[11px] uppercase" style={{ color: "#5C5348" }}>Kept in {keychain}. Never shown again.</p>
      {error && <p className="m-0 mt-1 text-[14px]" style={{ color: RED }}>{error}</p>}
    </div>
  );
}

function JobPanel({ job, onCancel }: { job: Job; onCancel: () => void }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [job.lines.length]);
  const head = {
    running: `${STEP_LABEL[job.step]}…`, done: `${STEP_LABEL[job.step]}: done`,
    failed: `${STEP_LABEL[job.step]}: didn't work`, cancelled: `${STEP_LABEL[job.step]}: cancelled`,
  }[job.state];
  const tone = job.state === "failed" ? RED : job.state === "done" ? "#2E6B63" : INK;
  return (
    <div className="border-2" style={{ borderColor: tone }} aria-live="polite">
      <div className="flex items-center justify-between px-4 py-2.5" style={{ background: tone, color: PAPER }}>
        <span className="font-shelf-display text-[24px] uppercase leading-none">{head}</span>
        {job.state === "running" && (
          <button type="button" onClick={onCancel} disabled={job.cancelling} className="shelf-focus font-shelf-mono text-[12px] uppercase underline underline-offset-4 disabled:opacity-50">
            {job.cancelling ? "Stopping…" : "Cancel"}
          </button>
        )}
      </div>
      {job.error && <p className="m-0 whitespace-pre-line px-4 pt-3 text-[15px]" style={{ color: RED }}>{job.error}</p>}
      {job.lines.length > 0 && (
        <pre ref={box} className="m-0 max-h-44 overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-shelf-mono text-[12px] leading-relaxed">
          {job.lines.join("\n")}
        </pre>
      )}
    </div>
  );
}

/** Wiping every app's data: tucked away, warned in red, and only after typing DELETE. */
function DeleteEverything() {
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const ready = typed.trim().toUpperCase() === "DELETE";
  return (
    <details className="group mt-16 border-t-2 pt-5" style={{ borderColor: RULE }}>
      <summary className="shelf-focus cursor-pointer list-none font-shelf-mono text-[12px] uppercase tracking-[0.04em] text-[#A39B8D] hover:text-[#EDE7DC]">
        <span aria-hidden className="mr-2 inline-block transition-transform group-open:rotate-90">›</span>Your data
      </summary>
      <div className="mt-5 max-w-2xl border-2 p-5" style={{ borderColor: RED, background: PAPER, color: INK }}>
        <h2 className="m-0 font-shelf-display text-[32px] font-normal uppercase leading-none" style={{ color: RED }}>Delete everything</h2>
        <p className="m-0 mt-3 text-[15px] leading-snug">
          <strong style={{ color: RED }}>Are you sure?</strong> This removes every app's data: all databases, every export
          and upload in <code>data/</code>, and every saved key. Your whole shelf is gone and it can't be undone.
        </p>
        <form className="mt-4 flex flex-wrap items-end gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!ready) return;
                setError(null);
                try {
                  await sendJson("DELETE", "/api/sources");
                  setTyped("");
                  setDone(true);
                } catch (err) {
                  setError(err instanceof ApiError ? err.message : String(err));
                }
                qc.invalidateQueries();
              }}>
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="font-shelf-mono text-[12px] uppercase">Type DELETE to confirm</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false}
                   className="shelf-focus h-11 border-2 bg-[#FBF6EC] px-3 text-[15px] outline-none" style={{ borderColor: RED }} />
          </label>
          <button type="submit" disabled={!ready}
                  className="shelf-focus h-11 px-5 text-[15px] font-bold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                  style={{ background: RED }}>
            Delete everything
          </button>
        </form>
        {done && <p className="m-0 mt-3 text-[15px]">Everything was deleted.</p>}
        {error && <p className="m-0 mt-3 text-[15px]" style={{ color: RED }}>{error}</p>}
      </div>
    </details>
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
