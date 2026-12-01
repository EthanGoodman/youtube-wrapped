/** The ads you sat through (port of stats/ads.py). */
import { type Db, num, type Value } from "./db";
import type { Range } from "./common";

// Advertiser: the ad video's channel (from the catalog), else the hint from the export
const BRAND = "COALESCE(v.channel_title, e.brand_hint)";

export function ads(db: Db, r: Range, limit = 15) {
  const p = r.params();
  const q = (sql: string, ...extra: Value[]) => db.tuples(sql, [...p, ...extra]);
  const counts = new Map(q("SELECT kind, COUNT(*) FROM entries WHERE local_date BETWEEN ? AND ? "
    + "AND kind IN ('ad', 'ad_impression', 'ad_click') GROUP BY kind").map(([k, n]) => [k as string, num(n)]));
  const nAds = counts.get("ad") ?? 0;
  const prerolls = num(q("SELECT COUNT(*) FROM entries WHERE local_date BETWEEN ? AND ? AND kind='ad' "
    + "AND preroll_for IS NOT NULL")[0]![0]);
  const watchH = num(q("SELECT SUM(CASE WHEN is_background=1 THEN 0 ELSE est_s END) FROM watches "
    + "WHERE local_date BETWEEN ? AND ?")[0]![0]) / 3600;

  const mostRepeated = q(`
    SELECT e.video_id, COUNT(*) n, COALESCE(v.title, MAX(e.title)), ${BRAND}, v.thumb_small,
           MIN(e.local_date), MAX(e.local_date)
    FROM entries e LEFT JOIN videos v ON v.video_id = e.video_id AND v.status = 'ok'
    WHERE e.local_date BETWEEN ? AND ? AND e.kind = 'ad' AND e.video_id IS NOT NULL
    GROUP BY e.video_id ORDER BY n DESC, e.video_id LIMIT ?`, limit)
    .map(([video_id, count, title, brand, thumb, first, last]) => ({ video_id, count, title, brand, thumb, first, last }));

  const brands = q(`
    SELECT ${BRAND} AS b, COUNT(*) n, COUNT(DISTINCT e.video_id) d
    FROM entries e LEFT JOIN videos v ON v.video_id = e.video_id AND v.status = 'ok'
    WHERE e.local_date BETWEEN ? AND ? AND e.kind IN ('ad', 'ad_click') AND b IS NOT NULL
    GROUP BY b ORDER BY n DESC, b LIMIT ?`, limit).map(([brand, count, distinct_ads]) => ({ brand, count, distinct_ads }));
  const identified = num(q(`SELECT COUNT(*) FROM entries e
    LEFT JOIN videos v ON v.video_id = e.video_id AND v.status = 'ok'
    WHERE e.local_date BETWEEN ? AND ? AND e.kind = 'ad' AND ${BRAND} IS NOT NULL`)[0]![0]);

  const busiest = q("SELECT local_date, COUNT(*) n FROM entries WHERE local_date BETWEEN ? AND ? "
    + "AND kind='ad' GROUP BY 1 ORDER BY n DESC, 1 LIMIT 1");
  const clicks = q("SELECT local_iso, title, brand_hint FROM entries WHERE local_date BETWEEN ? AND ? "
    + "AND kind='ad_click' ORDER BY epoch DESC, dedupe_key LIMIT ?", limit)
    .map(([local_iso, title, brand]) => ({ local_iso, title, brand }));
  const byYear = q("SELECT substr(local_date, 1, 4), COUNT(*) FROM entries WHERE local_date BETWEEN ? AND ? "
    + "AND kind='ad' GROUP BY 1 ORDER BY 1").map(([y, n]) => ({ year: Number(y), count: num(n) }));
  return {
    ads: nAds, homepage_impressions: counts.get("ad_impression") ?? 0,
    clicks: counts.get("ad_click") ?? 0, prerolls_linked: prerolls,
    ads_per_watch_hour: watchH ? nAds / watchH : null,
    brand_identified_pct: nAds ? identified / nAds : null,
    most_repeated: mostRepeated, top_brands: brands,
    busiest_day: busiest.length ? { date: busiest[0]![0], count: busiest[0]![1] } : null,
    recent_clicks: clicks, by_year: byYear,
  };
}
