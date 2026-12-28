import { useSyncExternalStore } from 'react';
import type { Beat, PendingServiceFile, ServiceConfig } from '../types';
import type { LicenseSlug } from './store';

export interface Line {
  beat: Beat;
  license: LicenseSlug;
}

/** What the purchase panel is showing. Kept outside React so any button can open it. */
export type Purchase =
  | { kind: 'choose'; beat: Beat }
  | { kind: 'cart' }
  | { kind: 'beats'; lines: Line[]; from: 'cart' | 'choose'; promo?: string }
  | { kind: 'service'; service: ServiceConfig; details: Record<string, string>; files: PendingServiceFile[] };

let current: Purchase | null = null;
const listeners = new Set<() => void>();
const set = (next: Purchase | null) => {
  current = next;
  listeners.forEach((l) => l());
};

export const openLicense = (beat: Beat) => set({ kind: 'choose', beat });
export const openCart = () => set({ kind: 'cart' });
export const buyNow = (beat: Beat, license: LicenseSlug) => set({ kind: 'beats', lines: [{ beat, license }], from: 'choose' });
export const openCheckout = (purchase: Purchase) => set(purchase);
export const closeCheckout = () => set(null);
export function usePurchase(): Purchase | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}
