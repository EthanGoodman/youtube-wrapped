/**
 * Small pieces of Python behaviour the stats depend on, so the numbers and orderings come out the same as
 * the Python app: day arithmetic, banker's rounding, fixed-point formatting, and code-point string order.
 */

const DAY_MS = 86_400_000;

/** Days since 1970-01-01 for a YYYY-MM-DD day. */
export function dayNumber(iso: string): number {
  return Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS);
}

export function fromDayNumber(n: number): string {
  const d = new Date(n * DAY_MS);
  const y = d.getUTCFullYear();
  return `${String(y).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export const addDays = (iso: string, n: number): string => fromDayNumber(dayNumber(iso) + n);
export const daysBetween = (a: string, b: string): number => dayNumber(b) - dayNumber(a);
/** Monday = 0 … Sunday = 6, like date.weekday(). */
export const weekday = (iso: string): number => (new Date(dayNumber(iso) * DAY_MS).getUTCDay() + 6) % 7;
export const ymd = (y: number, m: number, d: number): string =>
  `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Is this a real YYYY-MM-DD day (like date.fromisoformat accepting it)? */
export function isIsoDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return fromDayNumber(dayNumber(s)) === s;
}

/** Today's date in a time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Python's round(x) / round(x, n): to the nearest on the exact binary value, halves to the even neighbour
 * (round(1.775, 2) is 1.77: the double is just below 1.775).
 */
export function pyRound(x: number, ndigits = 0): number {
  if (ndigits) return Number(fixed(x, ndigits));
  const r = Math.round(x);
  return Math.abs(x - Math.trunc(x)) === 0.5 ? (Math.trunc(x) % 2 === 0 ? Math.trunc(x) : r) : r;
}

/** Python's f"{x:.nf}" (round-half-even on the exact binary value, like C's printf). */
export function fixed(x: number, n: number): string {
  if (!Number.isFinite(x)) return x > 0 ? "inf" : x < 0 ? "-inf" : "nan";
  // toFixed rounds the exact binary value half-up; only an exact tie can differ from printf.
  const s = x.toFixed(n);
  // an exact tie: the binary value's own decimal digits after the n-th are "5" and then nothing
  // (toFixed gives exact digits; scaling by 10^n first would round 1.775 up into a false tie)
  const rest = Math.abs(x).toFixed(Math.min(100, n + 40)).split(".")[1]?.slice(n) ?? "";
  if (/^50*$/.test(rest)) {
    const down = Math.floor(Math.abs(x) * 10 ** n);
    const even = down % 2 === 0 ? down : down + 1;
    const v = (even / 10 ** n) * Math.sign(x);
    return (v === 0 && x < 0 ? "-" : "") + v.toFixed(n);
  }
  return s;
}

/** Compare strings by Unicode code point, like Python's < on str. */
export function cmpStr(a: string, b: string): number {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

/** ISO 8601 like Python's datetime.isoformat() for an aware datetime: microseconds only when non-zero. */
export function localIso(epoch: number, offsetMin: number): string {
  let secs = Math.floor(epoch);
  let micro = pyRound((epoch - secs) * 1e6);
  if (micro >= 1_000_000) {
    secs += 1;
    micro -= 1_000_000;
  }
  const d = new Date((secs + offsetMin * 60) * 1000);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const sign = offsetMin < 0 ? "-" : "+";
  const off = Math.abs(offsetMin);
  return `${ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`
    + (micro ? `.${String(micro).padStart(6, "0")}` : "")
    + `${sign}${p2(Math.floor(off / 60))}:${p2(off % 60)}`;
}

/** datetime.fromtimestamp(epoch, timezone.utc).isoformat() */
export function utcIso(epoch: number): string {
  return localIso(epoch, 0);
}
