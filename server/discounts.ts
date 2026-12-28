import type Database from 'better-sqlite3';
import { CheckoutError, isDemoModeAllowed, isOrdersApiEnabled } from './paypal';

export type DiscountTarget = 'basic_lease' | 'exclusive_lease' | 'mix_master' | 'custom_beat';

export interface DiscountRow {
  id: string;
  code: string;
  kind: 'percent' | 'fixed';
  amount: number;
  applies_to: 'all' | DiscountTarget;
  max_uses: number | null;
  used_count: number;
  expires_at: string | null;
  active: number;
  created_at: string;
}

/** Hosted Buttons charge a fixed amount, so a discount is only possible through the Orders API. */
export function discountsAvailable(): boolean {
  return isOrdersApiEnabled() || isDemoModeAllowed();
}

export function resolveDiscount(
  db: Database.Database,
  rawCode: string | undefined,
  target: DiscountTarget,
  subtotalUsd: number,
): { code: string; discountUsd: number; totalUsd: number } | null {
  const code = (rawCode || '').trim().toUpperCase();
  if (!code) return null;
  if (!discountsAvailable()) throw new CheckoutError('Discount codes are not available for this checkout.', 400, 'discount_unavailable');

  const row = db.prepare(`SELECT * FROM discount_codes WHERE code = ?`).get(code) as DiscountRow | undefined;
  const expired = row?.expires_at && row.expires_at <= new Date().toISOString();
  const usedUp = row?.max_uses != null && row.used_count >= row.max_uses;
  if (!row || !row.active || expired || usedUp) throw new CheckoutError('This discount code is not valid.', 400, 'discount_invalid');
  if (row.applies_to !== 'all' && row.applies_to !== target) {
    throw new CheckoutError('This discount code does not apply to this item.', 400, 'discount_not_applicable');
  }

  const cents = Math.round(subtotalUsd * 100);
  const off = row.kind === 'percent' ? Math.round((cents * row.amount) / 100) : Math.round(row.amount * 100);
  const discountCents = Math.min(off, cents - 100); // PayPal cannot charge zero. One dollar is the floor.
  return { code: row.code, discountUsd: discountCents / 100, totalUsd: (cents - discountCents) / 100 };
}
