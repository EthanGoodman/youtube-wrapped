import { describe, expect, it } from "vitest";
import { trimLabels } from "../src/youtube/catalog";

const labels = {
  live0000001: { title: "Still up", creator_id: "UCok", creator: "Known Channel" },
  gone0000001: { title: "Deleted since", creator_id: "UCgone", creator: "Gone Channel" },
  later000001: { title: "Not looked up yet", creator_id: "UCok", creator: "Known Channel" },
  nothing0001: { title: null, creator_id: null, creator: null },
};

describe("trimming labels after the catalog lookup", () => {
  const out = trimLabels(
    labels,
    { live0000001: { status: "ok" }, gone0000001: { status: "missing" }, nothing0001: { status: "missing" } },
    { UCok: { status: "ok" }, UCgone: { status: "missing" } },
  );

  it("drops titles and channel names the catalog already has", () => {
    expect(out.live0000001).toEqual({ title: null, creator_id: "UCok", creator: null });
  });

  it("keeps them for deleted videos and channels", () => {
    expect(out.gone0000001).toEqual({ title: "Deleted since", creator_id: "UCgone", creator: "Gone Channel" });
  });

  it("keeps the title of anything not looked up yet", () => {
    expect(out.later000001).toEqual({ title: "Not looked up yet", creator_id: "UCok", creator: null });
  });

  it("drops labels with nothing left in them", () => {
    expect(out).not.toHaveProperty("nothing0001");
  });
});
