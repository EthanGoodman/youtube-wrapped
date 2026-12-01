/* Prime Video: Amazon's file covers everyone on the account, so after it's read, a two-step pop-up asks whose
   viewing is yours. Step 1: your devices (named plainly, with their top titles so you recognize them).
   Step 2: the shows and movies on those devices, all ticked; untick what wasn't you. */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, getJson, sendJson } from "../api";

const INK = "#1A1714";
const PAPER = "#F4EEE3";
const CARD = "#FBF6EC";
const SOFT = "#5C5348";
const MUSTARD = "#E2A93B";
const LINE = "#D9CFBC";

interface Device { key: string; name: string; code: string; hours: number; plays: number; years: [number, number] | null; top: string[] }
interface Title { key: string; name: string; kind: "show" | "movie"; by_device: Record<string, number> }
export interface Choices { devices: string[]; skip: string[] }
/** What the checklist shows: the export's devices and titles, and what was chosen before (if anything). */
export interface WhoseData { devices: Device[]; titles: Title[]; choices: Choices | null }
type Whose = { mode: "profiles" } | ({ mode: "account" } & WhoseData);

export function useWhose(enabled: boolean) {
  return useQuery<Whose, ApiError>({ queryKey: ["prime-whose"], queryFn: () => getJson("/api/sources/prime_video/whose"), enabled, retry: false });
}

/** The line on the Prime Video card: what you picked, and a way back into the pop-up. Opens it by itself the
 *  first time (right after your file is read). */
export function WhoseLine({ hasData }: { hasData: boolean }) {
  const qc = useQueryClient();
  const q = useWhose(hasData);
  // the Python app keeps the export: save the choice there and import again
  const saveOnServer = async (c: Choices) => {
    await sendJson("PUT", "/api/sources/prime_video/whose", c);
    await sendJson("POST", "/api/sources/prime_video/run/ingest");
    qc.invalidateQueries({ queryKey: ["prime-whose"] });
    qc.invalidateQueries({ queryKey: ["sources"] });
  };
  const [open, setOpen] = useState(false);
  const d = q.data;
  useEffect(() => {
    if (d?.mode === "account" && d.choices === null) setOpen(true);
  }, [d?.mode, d && "choices" in d ? d.choices : undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d || d.mode !== "account") return null;
  const c = d.choices;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
      <span className="font-semibold">
        {c ? `Yours: ${c.devices.length >= d.devices.length ? "all devices" : `${c.devices.length} ${c.devices.length === 1 ? "device" : "devices"}`}${c.skip.length ? `, ${c.skip.length} ${c.skip.length === 1 ? "title" : "titles"} left out` : ""}`
          : "Showing everyone on the account"}
      </span>
      <button type="button" onClick={() => setOpen(true)} className="shelf-focus ml-auto font-shelf-mono text-[12px] uppercase underline underline-offset-4">
        {c ? "Change" : "Choose what's yours"}
      </button>
      {open && <WhoseModal data={d} onSave={saveOnServer} onClose={() => setOpen(false)} />}
    </div>
  );
}

function hrs(h: number): string {
  return h >= 10 ? `${Math.round(h).toLocaleString()} hrs` : `${h.toFixed(1)} hrs`;
}

function Box({ on }: { on: boolean }) {
  return (
    <span aria-hidden className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center border-2" style={{ borderColor: INK, background: on ? INK : CARD }}>
      {on && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={PAPER} strokeWidth="3.5"><path d="M5 12l5 5 9-10" /></svg>}
    </span>
  );
}

/** The two-step checklist; `onSave` applies the choice (the import carries on with it). */
export function WhoseModal({ data, onSave, onClose }: { data: WhoseData; onSave: (c: Choices) => Promise<void>; onClose: () => void }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [devices, setDevices] = useState<Set<string>>(new Set(data.choices?.devices ?? []));
  const [skip, setSkip] = useState<Set<string>>(new Set(data.choices?.skip ?? []));
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  // nothing ticked means every device: not knowing is fine
  const chosen = useMemo(() => (devices.size ? devices : new Set(data.devices.map((d) => d.key))), [devices, data.devices]);
  // step 2: what was watched on your devices, most first
  const titles = useMemo(() => data.titles
    .map((t) => ({ ...t, mine: Object.entries(t.by_device).reduce((s, [k, v]) => s + (chosen.has(k) ? v : 0), 0) }))
    .filter((t) => t.mine > 0)
    .sort((a, b) => b.mine - a.mine), [data.titles, chosen]);
  const shown = titles.filter((t) => t.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const kept = titles.filter((t) => !skip.has(t.key));

  const flip = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n; };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave({ devices: [...chosen], skip: titles.filter((t) => skip.has(t.key)).map((t) => t.key) });
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#141312]/70 p-4 sm:items-center"
         onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Whose viewing is this?"
           className="flex max-h-[88vh] w-full max-w-[640px] flex-col border-2 font-shelf-sans" style={{ background: PAPER, borderColor: INK, color: INK }}>
        <header className="flex items-start gap-4 border-b-2 px-6 pb-4 pt-5" style={{ borderColor: INK }}>
          <div className="min-w-0 flex-1">
            <p className="m-0 font-shelf-mono text-[12px] uppercase tracking-[0.06em]" style={{ color: SOFT }}>
              Prime Video · Step {step} of 2
            </p>
            <h2 className="m-0 mt-1 font-shelf-display text-[40px] font-normal uppercase leading-[0.95]">
              {step === 1 ? "Which devices are yours?" : "Untick what wasn't you"}
            </h2>
            <p className="m-0 mt-1.5 text-[15px] leading-snug" style={{ color: SOFT }}>
              {step === 1 ? "Amazon's file has everyone on the account. Tick the ones you watch on, or skip this if you're not sure."
                : `Everything watched on ${!devices.size ? "the account" : devices.size === 1 ? "that device" : "those devices"}. Untick other people's shows and movies.`}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="shelf-focus h-10 w-10 shrink-0 border-2 font-shelf-display text-[24px] leading-none" style={{ borderColor: INK }}>×</button>
        </header>

        {step === 1 ? (
          <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-6 py-2">
            {data.devices.map((d) => {
              const on = devices.has(d.key);
              return (
                <li key={d.key} className="border-t first:border-t-0" style={{ borderColor: LINE }}>
                  <button type="button" role="checkbox" aria-checked={on} onClick={() => setDevices(flip(devices, d.key))}
                          className="shelf-focus flex w-full items-start gap-3 py-3 text-left">
                    <Box on={on} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-[17px] font-bold">{d.name}</span>
                        {d.name !== d.code && <span className="font-shelf-mono text-[11px] uppercase" style={{ color: SOFT }}>{d.code}</span>}
                      </span>
                      <span className="block text-[14px]" style={{ color: SOFT }}>
                        {hrs(d.hours)}{d.years ? ` · ${d.years[0] === d.years[1] ? d.years[0] : `${d.years[0]}–${d.years[1]}`}` : ""}
                      </span>
                      {d.top.length > 0 && <span className="block truncate text-[14px]">Mostly {d.top.join(", ")}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <>
            <div className="px-6 pt-3">
              <label className="flex h-11 items-center gap-2.5 border-2 px-3" style={{ borderColor: INK, background: CARD }}>
                <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={INK} strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                <span className="sr-only">Find a title</span>
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a show or movie" className="min-w-0 flex-1 border-0 bg-transparent text-[15px] outline-none" />
              </label>
            </div>
            <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-6 py-2">
              {shown.map((t) => {
                const on = !skip.has(t.key);
                return (
                  <li key={t.key} className="border-t first:border-t-0" style={{ borderColor: LINE }}>
                    <button type="button" role="checkbox" aria-checked={on} onClick={() => setSkip(flip(skip, t.key))}
                            className="shelf-focus flex w-full items-center gap-3 py-2.5 text-left">
                      <Box on={on} />
                      <span className="min-w-0 flex-1 truncate text-[16px]" style={{ color: on ? INK : SOFT, textDecoration: on ? "none" : "line-through" }}>{t.name}</span>
                      <span className="shrink-0 font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>{t.kind} · {hrs(t.mine)}</span>
                    </button>
                  </li>
                );
              })}
              {!shown.length && <li className="py-3 text-[15px]" style={{ color: SOFT }}>Nothing by that name.</li>}
            </ul>
          </>
        )}

        <footer className="flex flex-wrap items-center gap-3 border-t-2 px-6 py-4" style={{ borderColor: INK }}>
          <span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>
            {step === 1 ? (devices.size ? `${devices.size} picked` : "All devices") : `${kept.length} of ${titles.length} kept`}
          </span>
          {error && <span role="alert" className="text-[14px]" style={{ color: "#B8322A" }}>{error}</span>}
          <span className="ml-auto flex gap-2">
            {step === 2 && <button type="button" onClick={() => setStep(1)} className="shelf-focus h-11 border-2 px-4 text-[15px] font-bold" style={{ borderColor: INK }}>Back</button>}
            {step === 1
              ? <button type="button" onClick={() => setStep(2)} className="shelf-focus h-11 px-6 text-[15px] font-bold disabled:opacity-40" style={{ background: INK, color: PAPER }}>Next</button>
              : <button type="button" disabled={busy} onClick={save} className="shelf-focus h-11 px-6 text-[15px] font-bold disabled:opacity-50" style={{ background: MUSTARD, color: INK }}>{busy ? "Saving…" : "Save"}</button>}
          </span>
        </footer>
      </div>
    </div>
  );
}
