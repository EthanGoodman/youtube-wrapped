/* The "+ N more" slot at the end of the shelf: a short menu with the combined views (All games) and the apps not
   added yet. Not a book itself: combined views are built from the books on the shelf. */
import { useEffect, useRef, useState } from "react";
import { PlatformSummary } from "../../api";
import { num } from "../../format";
import { HubLink } from "../../platform";

/** flat: the phone's lying-flat list; slab: a dashed magazine on top of the magazine stack (opens upward) */
interface Props {
  views: PlatformSummary[]; toAdd: PlatformSummary[]; w: number; h: number; flat?: boolean; slab?: boolean;
  onHide?: (id: string) => void; hidden?: PlatformSummary[]; onShow?: (id: string) => void;
}

export function MoreSlot({ views, toAdd, w, h, flat = false, slab = false, onHide, hidden = [], onShow }: Props) {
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
  // the count is everything inside: apps you can add and apps you've hidden (hiding one just moves it in here)
  const inside = toAdd.length + hidden.length;
  const title = inside ? `+ ${inside} more` : "+ More";
  const label = [views.map((v) => v.name).join(", "), toAdd.length ? `${toAdd.length} apps you can add` : "",
                 hidden.length ? `${hidden.length} hidden` : ""].filter(Boolean).join("; ");
  // open where there's room: above or below the slot, toward whichever side keeps it on the page
  const [pos, setPos] = useState<{ up: boolean; left: boolean; max: number }>({ up: !flat, left: false, max: 420 });
  const toggle = () => {
    const box = ref.current?.getBoundingClientRect();
    if (box && !open) {
      const above = box.top - 16, below = window.innerHeight - box.bottom - 16;
      const up = !flat && above > below;
      setPos({ up, left: box.right < 300, max: Math.max(160, Math.min(440, up ? above : below)) });
    }
    setOpen((o) => !o);
  };
  return (
    <div ref={ref} className={`relative ${flat || slab ? "w-full" : "shrink-0"}`}>
      <button type="button" onClick={toggle} aria-expanded={open} aria-label={`More: ${label}`}
              className={flat || slab
                ? "shelf-slot shelf-focus flex h-14 w-full items-center justify-between border-2 border-dashed border-[#5C554B] px-4 text-[#A39B8D]"
                : "shelf-lift shelf-slot shelf-focus flex items-center justify-center border-2 border-dashed border-[#5C554B] text-[#A39B8D]"}
              style={flat || slab ? undefined : { width: w, height: h }}>
        <span aria-hidden className={`${flat || slab ? "" : "shelf-vertical"} font-shelf-display ${slab ? "text-[26px]" : "text-[30px]"} uppercase leading-none`}>{title}</span>
      </button>
      {open && (
        <div className={`absolute z-20 w-72 max-w-[calc(100vw-32px)] overflow-y-auto border-2 border-[#EDE7DC] bg-[#141312] p-1 ${pos.up ? "bottom-full mb-2" : "top-full mt-2"} ${flat || pos.left ? "left-0" : "right-0"}`}
             style={{ maxHeight: pos.max }}>
          {views.length > 0 && (
            <ul className="flex flex-col border-b border-[#3A3530] pb-1">
              {views.map((v) => (
                <li key={v.id}>
                  <HubLink to={`/${v.id}`} className="shelf-focus flex items-center justify-between gap-3 px-3 py-2.5 text-[#EDE7DC] no-underline hover:bg-[#2A2622]">
                    <span className="flex flex-col">
                      <span className="text-[16px] font-bold">{v.name}</span>
                      <span className="text-[12px] text-[#C9C2B5]">Every game platform together</span>
                    </span>
                    <span className="font-shelf-mono text-[12px] text-[#C9C2B5]">{num(Math.round((v.est_s ?? 0) / 3600))} hrs</span>
                  </HubLink>
                </li>
              ))}
            </ul>
          )}
          {toAdd.length > 0 && (
            <ul className="flex flex-col pt-1">
              {toAdd.map((p) => (
                <li key={p.id} className="flex items-center">
                  <HubLink to={`/sources?add=${p.id}`} className="shelf-focus flex min-w-0 flex-1 items-center justify-between gap-3 px-3 py-2 text-[15px] text-[#EDE7DC] no-underline hover:bg-[#2A2622]">
                    <span>+ {p.name}</span>
                  </HubLink>
                  {onHide && (
                    <button type="button" onClick={() => onHide(p.id)} aria-label={`Take ${p.name} off your shelf`}
                            className="shelf-focus shrink-0 px-2.5 py-2 font-shelf-mono text-[11px] uppercase text-[#A39B8D] underline-offset-2 hover:text-[#EDE7DC] hover:underline">Hide</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {hidden.length > 0 && onShow && (
            <div className={toAdd.length || views.length ? "mt-1 border-t border-[#3A3530] pt-1" : ""}>
              <span className="block px-3 pb-1 pt-2 font-shelf-mono text-[11px] uppercase text-[#A39B8D]">Hidden from your shelf</span>
              <ul className="flex flex-col">
                {hidden.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[15px] text-[#A39B8D]">
                    <span>{p.name}</span>
                    <button type="button" onClick={() => onShow(p.id)} aria-label={`Put ${p.name} back on your shelf`}
                            className="shelf-focus font-shelf-mono text-[11px] uppercase text-[#EDE7DC] underline-offset-2 hover:underline">Show</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
