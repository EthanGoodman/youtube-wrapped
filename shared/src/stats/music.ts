/**
 * Music-only stats: top albums, an album's page, and the records only music has (on repeat, most skipped). Artists
 * and tracks use the shared lists and pages (creators = artists, items = tracks). Port of stats/music.py.
 */
import { type Db, num, type Value } from "./db";
import { EVER, type Filters, type Range, ranked, where } from "./common";
import * as details from "./details";
import { attach } from "./tops";

const ALBUM_INFO = `
SELECT a.album_id AS k, a.title, a.cover_small AS cover, a.released, a.creator_id AS artist_id, cr.title AS artist
FROM albums a LEFT JOIN creators cr ON cr.creator_id = a.creator_id
WHERE a.album_id IN ({ph})
`;
const TRACK_ALBUM = "JOIN items ia ON ia.item_id = w.video_id";

export function topAlbums(db: Db, r: Range, f: Filters, limit = 50) {
  const items = ranked(db, "ia.album_id", r, f, { limit, joins: "JOIN items ia ON ia.item_id = pv.video_id", preAggregateByVideo: true });
  return attach(db, items, ALBUM_INFO);
}

export function album(db: Db, albumId: string, r: Range, f: Filters) {
  const info = db.rows(ALBUM_INFO.replace("{ph}", "?"), [albumId])[0];
  if (!info) return null;
  const cond = "ia.album_id = ?";
  const params = [albumId];
  return {
    album: { title: info.title, cover: info.cover, released: info.released, artist_id: info.artist_id, artist: info.artist, album_id: albumId },
    range: r.toDict(),
    in_range: details.subsetTotals(db, r, f, TRACK_ALBUM, cond, params),
    all_time: details.subsetTotals(db, EVER, f, TRACK_ALBUM, cond, params),
    top_videos: details.topVideosIn(db, r, f, TRACK_ALBUM, cond, params, 50),
    monthly: details.subsetMonthly(db, f, TRACK_ALBUM, cond, params),
    clock: details.subsetClock(db, r, f, TRACK_ALBUM, cond, params),
  };
}

function track(db: Db, itemId: string): Record<string, Value> {
  const row = db.rows(`SELECT i.item_id, i.title, i.thumb_small, i.creator_id, cr.title AS artist, a.cover_small
    FROM items i LEFT JOIN creators cr ON cr.creator_id = i.creator_id LEFT JOIN albums a ON a.album_id = i.album_id
    WHERE i.item_id = ?`, [itemId])[0];
  if (!row) return { key: itemId };
  return { key: row.item_id!, title: row.title!, artist: row.artist!, artist_id: row.creator_id!, cover: row.thumb_small || row.cover_small || null };
}

/** Python compares tuples (skips, item_id): more skips win, then the larger id. */
const later = (a: string, b: string) => {
  const x = [...a].map((c) => c.codePointAt(0)!);
  const y = [...b].map((c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return x.length > y.length;
};

/**
 * On repeat: the most streams of one track in a single day. Most skipped: the track you skipped most (all time;
 * skips aren't streams, so they're counted per track at build time).
 */
export function records(db: Db, r: Range, f: Filters) {
  const [wSql, p] = where(r, f);
  const rep = db.one(`SELECT w.local_date, w.video_id, COUNT(*) n FROM watches w WHERE ${wSql}
    GROUP BY 1, 2 ORDER BY n DESC, w.local_date, w.video_id LIMIT 1`, p);
  let skipped: [string, number] | null = null;
  for (const [itemId, extra] of db.tuples(`SELECT item_id, extra FROM items WHERE extra LIKE '%"skips"%'`)) {
    const s = num((JSON.parse(String(extra ?? "{}")) as { skips?: number }).skips ?? 0);
    const id = String(itemId);
    if (s && (skipped === null || s > skipped[1] || (s === skipped[1] && later(id, skipped[0])))) skipped = [id, s];
  }
  return {
    on_repeat: rep && num(rep[2]) > 1 ? { ...track(db, String(rep[1])), date: rep[0], count: num(rep[2]) } : null,
    most_skipped: skipped ? { ...track(db, skipped[0]), skips: skipped[1] } : null,
  };
}
