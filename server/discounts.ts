import type Database from 'better-sqlite3';
import { CheckoutError, isDemoModeAllowed, isOrdersApiEnabled } from './paypal';

export type DiscountTarget = 'basic_lease' | 'exclusive_lease' | 'mix_master' | 'custom_beat';

export interface DiscountRow {
  id: string;
  code: string;
  kind: 'percent' | 'fixed';
  amount: number;
  applies_to: 'all' | DiscountTarget;
  min_subtotal_usd: number;
  max_uses: number | null;
  used_count: number;
  expires_at: string | null;
  active: number;
  created_at: string;
}

export interface DiscountLine {
  target: DiscountTarget;
  priceUsd: number;
}

export interface DiscountResult {
  code: string;
  subtotalUsd: number;
  discountUsd: number;
  totalUsd: number;
  /** What each line costs after the discount, in the order the lines came in. */
  lineTotals: number[];
}

/** Hosted Buttons charge a fixed amount, so a discount is only possible through the Orders API. */
export function discountsAvailable(): boolean {
  return isOrdersApiEnabled() || isDemoModeAllowed();
}

const toCents = (usd: number) => Math.round(usd * 100);

/** The only place a discount is calculated. Whatever the browser shows, checkout uses this result. */
export function resolveDiscount(db: Database.Database, rawCode: string | undefined, lines: DiscountLine[]): DiscountResult | null {
  const code = (rawCode || '').trim().toUpperCase();
  if (!code) return null;
  if (!discountsAvailable()) throw new CheckoutError('Promo codes are not available for this checkout.', 400, 'discount_unavailable');

  const row = db.prepare(`SELECT * FROM discount_codes WHERE code = ?`).get(code) as DiscountRow | undefined;
  if (!row || !row.active) throw new CheckoutError('This promo code is not valid.', 400, 'discount_invalid');
  if (row.expires_at && row.expires_at <= new Date().toISOString()) throw new CheckoutError('This promo code has expired.', 400, 'discount_invalid');
  if (row.max_uses != null && row.used_count >= row.max_uses) throw new CheckoutError('This promo code has been used up.', 400, 'discount_invalid');

  const prices = lines.map((l) => toCents(l.priceUsd));
  const subtotal = prices.reduce((a, b) => a + b, 0);
  if (subtotal < toCents(row.min_subtotal_usd)) {
    throw new CheckoutError(`This promo code needs an order of at least $${row.min_subtotal_usd.toFixed(2)}.`, 400, 'discount_minimum');
  }
  const eligible = lines.map((l) => row.applies_to === 'all' || row.applies_to === l.target);
  const base = prices.reduce((sum, p, i) => sum + (eligible[i] ? p : 0), 0);
  if (!base) throw new CheckoutError('This promo code does not apply to anything in this order.', 400, 'discount_not_applicable');

  const wanted = row.kind === 'percent' ? Math.round((base * row.amount) / 100) : Math.min(base, toCents(row.amount));
  const off = Math.min(wanted, subtotal - 1); // PayPal cannot charge zero, so one cent always remains.

  // Spread over the eligible lines so every beat keeps its true share of the revenue. The last one takes the rounding.
  let left = off;
  const last = eligible.lastIndexOf(true);
  const totals = prices.map((p, i) => {
    if (!eligible[i]) return p;
    const part = i === last ? left : Math.min(left, Math.floor((off * p) / base));
    left -= part;
    return p - part;
  });
  return { code: row.code, subtotalUsd: subtotal / 100, discountUsd: off / 100, totalUsd: (subtotal - off) / 100, lineTotals: totals.map((t) => t / 100) };
}
