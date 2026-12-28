import { useSyncExternalStore } from 'react';
import type { Beat, PendingServiceFile, ServiceConfig } from '../types';
import type { LicenseSlug } from './store';

/** What the purchase panel is showing. Kept outside React so any button can open it. */
export type Purchase =
  | { kind: 'choose'; beat: Beat }
  | { kind: 'beat'; beat: Beat; license: LicenseSlug }
  | { kind: 'service'; service: ServiceConfig; details: Record<string, string>; files: PendingServiceFile[] };

let current: Purchase | null = null;
const listeners = new Set<() => void>();
const set = (next: Purchase | null) => {
  current = next;
  listeners.forEach((l) => l());
};

export const openLicense = (beat: Beat) => set({ kind: 'choose', beat });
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
