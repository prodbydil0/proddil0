import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Beat, LicenseConfig, PublicSiteConfig, ServiceConfig } from '../types';
import type { Track } from './player';
import { api } from './api';

export interface StoreData {
  site: PublicSiteConfig;
  licenses: LicenseConfig[];
  services: ServiceConfig[];
  beats: Beat[];
  reload: () => Promise<void>;
}

export const StoreContext = createContext<StoreData | null>(null);
export function useStore(): StoreData {
  const value = useContext(StoreContext);
  if (!value) throw new Error('Store data is not loaded.');
  return value;
}

/** A value kept in localStorage and shared between components and browser tabs. */
function persisted<T>(key: string, fallback: T) {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  let value = read();
  const subs = new Set<() => void>();
  window.addEventListener('storage', (e) => {
    if (e.key !== key) return;
    value = read();
    subs.forEach((s) => s());
  });
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* private mode: keep it for this visit only */
      }
      subs.forEach((s) => s());
    },
    use: (): T =>
      useSyncExternalStore(
        (cb) => {
          subs.add(cb);
          return () => subs.delete(cb);
        },
        () => value,
        () => value,
      ),
  };
}

export type LicenseSlug = 'basic_lease' | 'exclusive_lease';
export interface CartItem {
  beatId: string;
  license: LicenseSlug;
}

export const favorites = persisted<string[]>('dil0.favorites', []);
export const cart = persisted<CartItem[]>('dil0.cart', []);
export const promo = persisted<string>('dil0.promo', '');
export const catalogView = persisted<'grid' | 'list'>('dil0.view', 'grid');

export function toggleFavorite(id: string): void {
  const now = favorites.get();
  favorites.set(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
}
export function putInCart(item: CartItem): void {
  cart.set([...cart.get().filter((x) => x.beatId !== item.beatId), item]);
}
export function removeFromCart(beatId: string): void {
  cart.set(cart.get().filter((x) => x.beatId !== beatId));
}

function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
function storedId(storage: Storage, key: string, prefix: string): string {
  try {
    const known = storage.getItem(key);
    if (known && /^[a-zA-Z0-9_-]{8,128}$/.test(known)) return known;
    const id = randomId(prefix);
    storage.setItem(key, id);
    return id;
  } catch {
    return randomId(prefix);
  }
}
/** Random ID with no personal data in it. Same key as version 2, so visitor counts continue. */
export const visitorId = () => storedId(localStorage, 'proddil0_visitor_sid', 'v');
export const checkoutSession = () => storedId(sessionStorage, 'proddil0_checkout_session', 's');

export function toTrack(beat: Beat): Track {
  return {
    id: beat.id,
    title: beat.title,
    subtitle: `${beat.bpm} BPM, ${beat.musical_key}`,
    cover: beat.cover_url,
    src: beat.preview_audio_url,
    duration: beat.duration_sec,
    waveform: beat.waveform,
    href: `/beat/${beat.slug}`,
    onListen: () => void api('/api/analytics/play', { body: { beatId: beat.id, sessionId: visitorId() } }).catch(() => undefined),
  };
}
