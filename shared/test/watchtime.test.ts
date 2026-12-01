/** The same cases as backend/tests/test_watchtime.py. */
import { describe, expect, it } from "vitest";
import { cleanTags } from "../src/youtube/build";
import { compute, findPrerolls, type Raw, WATCH_CONFIG } from "../src/youtube/watchtime";

const C = { ...WATCH_CONFIG, bg_keywords: ["sleep", "rain"] };
const H = 3600;
let nextId = 1;

function v(t: number, dur: number | null = 600, kw: Partial<Raw> & { vid?: string } = {}): Raw {
  const { vid, kind, ...rest } = kw;
  return { entry_id: nextId++, kind: kind ?? "video", epoch: t, video_id: vid ?? `v${t}`, channel_id: "UC1", duration_s: dur, ...rest };
}
const ad = (t: number): Raw => ({ entry_id: nextId++, kind: "ad", epoch: t });
const est = (rows: Raw[], c = C) => compute(rows, c).map((w) => w.est_s);

describe("watch time estimate", () => {
  it("is limited by the gap to the next video", () => {
    expect(est([v(0, 600), v(240, 600)])[0]).toBe(240);
  });

  it("is limited by the video's length", () => {
    const out = compute([v(0, 300), v(1200, 300)], C);
    expect(out[0]).toMatchObject({ est_s: 300, est_method: "full" });
  });

  it("uses the length, capped, for the last video of a session", () => {
    expect(est([v(0, 900), v(5 * H, 60)])[0]).toBe(900);
    expect(est([v(0, 10 * H), v(20 * H, 60)])[0]).toBe(3 * H);
    expect(est([v(0, 900)])).toEqual([900]);
  });

  it("drops ads before measuring gaps", () => {
    const out = compute([v(0, 600), ad(100), ad(130), ad(395), v(400, 600)], C);
    expect(out).toHaveLength(2);
    expect(out[0]!.est_s).toBe(400);
  });

  it("falls back to 10 minutes when the length is unknown", () => {
    const out = compute([v(0, null, { kind: "unavailable" }), v(300, null, { kind: "unavailable" }), v(300 + 2 * H, 60)], C);
    expect(out.slice(0, 2).map((w) => w.est_s)).toEqual([300, 600]);
    expect(new Set(out.slice(0, 2).map((w) => w.est_method))).toEqual(new Set(["fallback"]));
    expect(out[0]).toMatchObject({ duration_s: null, max_s: null });
  });

  it("treats live streams as unknown length", () => {
    const out = compute([v(0, 0, { live: "live", was_live: 1 }), v(20 * 60, 60)], C);
    expect(out[0]).toMatchObject({ est_s: 600, is_live: 1, est_method: "fallback" });
  });

  it("caps 'max possible' for archived 24/7 streams", () => {
    const out = compute([v(0, 35_000 * H, { was_live: 1 }), v(30 * H, 600)], C);
    expect(out[0]).toMatchObject({ max_s: 12 * H, est_s: 3 * H });
    expect(out[1]!.max_s).toBe(600);
  });

  it("splits sessions at gaps over 30 minutes", () => {
    const rows = [v(0), v(600), v(1200), v(1200 + 31 * 60), v(1200 + 40 * 60), v(10 * H)];
    expect(compute(rows, C).map((w) => w.session_id)).toEqual([1, 1, 1, 2, 2, 3]);
    expect(compute([v(0), v(1800)], C).map((w) => w.session_id)).toEqual([1, 1]);
  });

  it("moves a delayed log back to its pre-roll ad", () => {
    const out = compute([ad(0), v(6 * H + 14, 10 * H, { title: "Rain sounds for sleeping" }), v(16 * H, 300)], C);
    expect(out[0]).toMatchObject({ delayed_fix: 1, start_epoch: 0, is_background: 1, est_s: 3 * H });
    expect(compute([ad(0), v(6 * H - 30, null, { kind: "unavailable" })], C)[0]!.delayed_fix).toBe(1);
    expect(compute([ad(0), v(6 * H + 90, 0, { live: "live" })], C)[0]!.delayed_fix).toBe(1);
  });

  it("leaves a log alone when the fix doesn't fit", () => {
    expect(compute([ad(0), v(6 * H, 600)], C)[0]!.delayed_fix).toBe(0);
    expect(compute([ad(0), v(5 * H, 10 * H)], C)[0]!.delayed_fix).toBe(0);
    expect(compute([ad(0), v(60, 300), v(6 * H, 10 * H)], C)[1]!.delayed_fix).toBe(0);
    expect(compute([ad(0), v(6 * H, 10 * H)], { ...C, delay_enabled: false })[0]!.delayed_fix).toBe(0);
  });

  it("measures the previous video's gap to the corrected start", () => {
    const out = compute([v(0, 3 * H), ad(600), v(600 + 6 * H, 10 * H)], C);
    expect(out[0]).toMatchObject({ gap_next_s: 600, est_s: 600 });
  });

  it("detects Shorts by shape, title hint or length", () => {
    const s = compute([
      v(0, 45, { embed_w: 563, embed_h: 1000 }),
      v(100, 150, { embed_w: 1000, embed_h: 1000 }),
      v(200, 120, { embed_w: 1778, embed_h: 1000 }),
      v(300, 200, { embed_w: 563, embed_h: 1000 }),
      v(400, 120, { title: "cool trick #shorts" }),
      v(500, 50),
      v(600, 90),
      v(700, 30, { kind: "music" }),
    ], C);
    expect(s.map((w) => w.short_basis)).toEqual(["shape", "shape", null, null, "hint", "duration", null, null]);
    expect(s.map((w) => w.bucket)).toEqual(["short", "short", "long", "long", "short", "short", "long", "music"]);
  });

  it("detects background audio", () => {
    const c = { ...C, bg_channels: ["UCsleepy"] };
    const out = compute([
      v(0, 2 * H, { title: "Rain sounds" }),
      v(10 * H, 300, { title: "rain in the city vlog" }),
      v(20 * H, 2 * H, { title: "Podcast ep 4" }),
      v(30 * H, 2 * H, { title: "x", tags: ["deep sleep"] }),
      v(40 * H, 0, { title: "Sleep music", live: "live" }),
      { entry_id: nextId++, kind: "video", epoch: 50 * H, video_id: "x", channel_id: "UCsleepy", duration_s: 60 },
    ], c);
    expect(out.map((w) => w.is_background)).toEqual([1, 0, 0, 1, 1, 1]);
  });

  it("rounds halves to even, like Python", () => {
    expect(est([v(0, 600), v(240.5, 600)])[0]).toBe(240);
    expect(est([v(0, 600), v(241.5, 600)])[0]).toBe(242);
  });
});

describe("pre-roll ads", () => {
  it("belong to the next video within the window, with no video between", () => {
    const rows = [{ id: 1, kind: "ad", epoch: 0 }, { id: 2, kind: "ad", epoch: 30 }, { id: 3, kind: "video", epoch: 50 },
      { id: 4, kind: "ad", epoch: 100 }, { id: 5, kind: "video", epoch: 500 }];
    expect([...findPrerolls(rows, 60)]).toEqual([[1, 3], [2, 3]]);
  });
});

describe("tags", () => {
  it("are cleaned like the Python app's", () => {
    const tags = ["FIFA 19", "fifa 19", " #Ultimate  Team ", "W2S", "w2s", "2019", "a", "video", "pack opening"];
    expect(cleanTags(tags, "W2S", new Set(["video"]))).toEqual(["fifa 19", "ultimate team", "pack opening"]);
  });
});
