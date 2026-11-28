/* An app not added yet: an empty dashed slot that says how long its data takes to arrive. */
import { PlatformSummary } from "../../api";
import { HubLink } from "../../platform";
import { shortWait } from "./scale";

export function waitLabel(p: PlatformSummary): string {
  return p.implemented ? shortWait(p.export_wait) : "Coming soon";
}

function slotLabel(p: PlatformSummary): string {
  const wait = shortWait(p.export_wait);
  const arrives = wait ? ` Your data takes ${wait} to arrive.` : "";
  return p.implemented ? `Add ${p.name}.${arrives}` : `${p.name} is coming soon.${arrives}`;
}

interface Props { p?: PlatformSummary; more?: number; w: number; h: number; flat?: boolean; onHide?: () => void }

/** Take an app you'll never add off the shelf (it comes back from Add an app, or once it has data). */
function HideButton({ name, onHide, flat }: { name: string; onHide: () => void; flat: boolean }) {
  return (
    <button type="button" onClick={onHide} aria-label={`Take ${name} off your shelf`} title={`Take ${name} off your shelf`}
            className={`shelf-focus absolute z-10 flex h-8 w-8 items-center justify-center text-[24px] leading-none text-[#A39B8D] hover:text-[#EDE7DC] ${
              flat ? "right-2 top-1/2 -translate-y-1/2" : "right-1 top-1 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:focus-visible:opacity-100"}`}>
      ×
    </button>
  );
}

/** A slot for one app (`p`), or the "+ N more" slot (`more`). */
export function EmptySlot({ p, more, w, h, flat = false, onHide }: Props) {
  if (!p || !onHide) return <Slot p={p} more={more} w={w} h={h} flat={flat} lift />;
  return (
    <div className={`group relative ${flat ? "w-full" : "shelf-lift shrink-0"}`}>
      <Slot p={p} more={more} w={w} h={h} flat={flat} lift={false} />
      <HideButton name={p.name} onHide={onHide} flat={flat} />
    </div>
  );
}

function Slot({ p, more, w, h, flat = false, lift }: Props & { lift: boolean }) {
  const to = p ? `/sources?add=${p.id}` : "/sources";
  const title = p ? `+ ${p.name}` : `+ ${more} more`;
  const wait = p ? waitLabel(p) : "";
  const label = p ? slotLabel(p) : `${more} more apps you can add`;
  if (flat) {
    return (
      <HubLink to={to} aria-label={label}
               className={`shelf-slot shelf-focus flex h-14 w-full items-center justify-between border-2 border-dashed border-[#5C554B] px-4 text-[#A39B8D] ${p ? "pr-12" : ""}`}>
        <span aria-hidden className="font-shelf-display text-[26px] uppercase leading-none">{title}</span>
        {wait && <span aria-hidden className="font-shelf-mono text-[12px] uppercase">{wait}</span>}
      </HubLink>
    );
  }
  return (
    <HubLink to={to} aria-label={label}
             className={`${lift ? "shelf-lift" : ""} shelf-slot shelf-focus flex shrink-0 items-center justify-center border-2 border-dashed border-[#5C554B] text-[#A39B8D]`}
             style={{ width: w, height: h }}>
      <span aria-hidden className="shelf-vertical flex items-center gap-3">
        <span className="font-shelf-display text-[34px] uppercase leading-none">{title}</span>
        {wait && <span className="font-shelf-mono text-[12px] uppercase">{wait}</span>}
      </span>
    </HubLink>
  );
}
