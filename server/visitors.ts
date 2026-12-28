import crypto from 'crypto';
import { getDb } from './db';
import { COUNTRIES } from '../src/lib/countries';
import type { VisitorAnalyticsResponse, VisitorCountryStat, VisitorLocation, VisitorPlace } from '../src/types';

const DAY_MS = 86_400_000;
const RANGES = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS } as const;
/** The store reports in every two minutes while its tab is visible, so five minutes covers one lost message. */
const ONLINE_MS = 5 * 60_000;

/** Every number is counted in the database, so a busy store does not lose visitors to a row limit. */
export function buildVisitorReport(rawRange: string): VisitorAnalyticsResponse {
  const db = getDb();
  const range = (rawRange in RANGES ? rawRange : 'all') as VisitorAnalyticsResponse['range'];
  const since = range === 'all' ? '' : new Date(Date.now() - RANGES[range]).toISOString();
  const online = new Date(Date.now() - ONLINE_MS).toISOString();

  const total = db
    .prepare(`SELECT COUNT(*) AS visitors, COALESCE(SUM(visit_count), 0) AS views, COALESCE(SUM(last_seen_at >= @online), 0) AS online FROM site_visitors WHERE last_seen_at >= @since`)
    .get({ since, online }) as { visitors: number; views: number; online: number };

  const countries = db
    .prepare(
      `SELECT COALESCE(NULLIF(country_code, ''), 'XX') AS country_code, MAX(country_name) AS country_name, COUNT(*) AS visitors, SUM(last_seen_at >= @online) AS active_now, SUM(visit_count) AS page_views
       FROM site_visitors WHERE last_seen_at >= @since GROUP BY 1 ORDER BY visitors DESC, active_now DESC, country_name`,
    )
    .all({ since, online }) as VisitorCountryStat[];
  const known = countries.filter((c) => c.country_code !== 'XX');

  // One pin per place. Some hosts only tell the country, so those visitors share a pin in its middle.
  const groups = db
    .prepare(
      `SELECT country_code, MAX(country_name) AS country_name, city, AVG(latitude) AS latitude, AVG(longitude) AS longitude, COUNT(*) AS visitors, SUM(last_seen_at >= @online) AS active_now, MAX(last_seen_at) AS last_seen_at
       FROM (SELECT *, latitude IS NOT NULL AND longitude IS NOT NULL AND NOT (latitude = 0 AND longitude = 0) AS located FROM site_visitors WHERE last_seen_at >= @since)
       WHERE located OR country_code != 'XX'
       GROUP BY located, country_code, city, CASE WHEN located THEN ROUND(latitude, 1) END, CASE WHEN located THEN ROUND(longitude, 1) END
       ORDER BY active_now DESC, last_seen_at DESC LIMIT 300`,
    )
    .all({ since, online }) as Array<Omit<VisitorPlace, 'id' | 'approximate'> & { latitude: number | null; longitude: number | null }>;
  const mapPoints: VisitorPlace[] = [];
  for (const g of groups) {
    const middle = COUNTRIES[g.country_code];
    const exact = g.latitude !== null && g.longitude !== null && (g.latitude !== 0 || g.longitude !== 0);
    if (!exact && !middle) continue;
    const longitude = exact ? g.longitude! : middle[1];
    const latitude = exact ? g.latitude! : middle[2];
    mapPoints.push({ ...g, id: `${g.country_code}_${g.city}_${latitude.toFixed(1)}_${longitude.toFixed(1)}`, latitude, longitude, approximate: !exact });
  }

  const rows = db
    .prepare(
      `SELECT session_id, country_code, country_name, city, region, page_path, device_type, visit_count, first_seen_at, last_seen_at, last_seen_at >= @online AS is_active
       FROM site_visitors WHERE last_seen_at >= @since ORDER BY last_seen_at DESC LIMIT 150`,
    )
    .all({ since, online }) as Array<Omit<VisitorLocation, 'id' | 'is_active'> & { session_id: string; is_active: number }>;
  const visitors = rows.map(({ session_id, is_active, ...r }) => ({
    ...r,
    // The session id lives in the visitor's browser. The studio only needs something to tell rows apart.
    id: crypto.createHash('sha256').update(session_id).digest('hex').slice(0, 12),
    is_active: Boolean(is_active),
  }));

  return {
    range,
    generatedAt: new Date().toISOString(),
    summary: {
      activeNow: total.online,
      totalVisitors: total.visitors,
      totalPageViews: total.views,
      countriesCount: known.length,
      unknownLocation: countries.find((c) => c.country_code === 'XX')?.visitors || 0,
    },
    countries: known,
    visitors,
    mapPoints,
  };
}
