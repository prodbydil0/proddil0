import crypto from 'crypto';
import { getDb } from './db';
import type { BeatSaleState } from './paypal';

export interface LicenseSnapshot {
  licenseName: string;
  licenseVersion: number;
  terms: Record<string, string>;
  contractTemplate: string;
}

/** One licensed beat inside an order. An order holds one or more of them. */
export interface OrderBeatItem extends BeatSaleState {
  id: string;
  beat_id: string;
  title: string;
  slug: string | null;
  bpm: number;
  musical_key: string;
  cover_url: string;
  license_slug: 'basic_lease' | 'exclusive_lease';
  license_name: string;
  included_files_json: string;
  unit_price_usd: number;
  paid_usd: number;
  terms_snapshot_json: string | null;
  exclusive_sold_at: string | null;
}

export function beatItemsOf(orderId: string): OrderBeatItem[] {
  return getDb()
    .prepare(
      `SELECT i.id, i.item_ref_id AS beat_id, COALESCE(b.title, i.title) AS title, b.slug, b.bpm, b.musical_key, b.cover_url,
              i.license_slug, COALESCE(l.name, i.subtitle) AS license_name, l.included_files_json, i.unit_price_usd, i.paid_usd, i.terms_snapshot_json,
              b.status, b.is_vault, b.release_at, b.exclusive_sold_at, b.private_mp3_path, b.private_wav_path, b.private_zip_path
       FROM order_items i
       LEFT JOIN beats b ON b.id = i.item_ref_id
       LEFT JOIN licenses l ON l.id = i.license_id
       WHERE i.order_id = ? AND i.item_type = 'beat_license' ORDER BY i.rowid`,
    )
    .all(orderId) as OrderBeatItem[];
}

export function licenseSnapshotOf(item: Pick<OrderBeatItem, 'terms_snapshot_json' | 'license_name'>): LicenseSnapshot {
  const fallback: LicenseSnapshot = {
    licenseName: item.license_name || 'Beat License',
    licenseVersion: 1,
    terms: {},
    contractTemplate: 'prod.dil0 License Agreement for {{BEAT_TITLE}}, Order {{ORDER_NUMBER}}',
  };
  try {
    return { ...fallback, ...(JSON.parse(item.terms_snapshot_json || '{}') as Partial<LicenseSnapshot>) };
  } catch {
    return fallback;
  }
}

export const DOWNLOAD_DAYS = 7;

export interface BeatDownload {
  beat_id: string;
  token: string;
  expires_at: string;
  download_count: number;
  max_downloads: number;
}

/** The working download link of every beat in the order. */
export function currentDownloads(orderId: string): BeatDownload[] {
  return getDb()
    .prepare(`SELECT beat_id, token, expires_at, download_count, max_downloads FROM download_entitlements WHERE order_id = ? AND revoked = 0 ORDER BY created_at, rowid`)
    .all(orderId) as BeatDownload[];
}

/** Writes a fresh expiring link per beat. The caller has already checked that the order is paid. */
export function issueDownloads(order: { id: string; customer_email: string }, beatIds: string[]): void {
  const now = new Date();
  const insert = getDb().prepare(
    `INSERT INTO download_entitlements (id, order_id, beat_id, customer_email, token, mp3_allowed, wav_allowed, zip_allowed, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`,
  );
  const expires = new Date(now.getTime() + DOWNLOAD_DAYS * 86_400_000).toISOString();
  for (const beatId of beatIds) insert.run(crypto.randomUUID(), order.id, beatId, order.customer_email, crypto.randomBytes(24).toString('hex'), expires, now.toISOString());
}

export const downloadUrls = (token: string) => ({
  mp3_url: `/api/downloads/${token}/mp3`,
  wav_url: `/api/downloads/${token}/wav`,
  zip_url: `/api/downloads/${token}/zip`,
});
