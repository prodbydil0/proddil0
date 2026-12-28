import { useSyncExternalStore } from 'react';

/** Same interface as src/lib/router.ts. The address stays in memory, and the page name goes into the #hash. */
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

const NAMED = ['licenses', 'services', 'orders', 'cart', 'favorites'];
function toHash(url: string): string {
  const { pathname, searchParams } = new URL(url, 'http://x');
  const [, first = '', second = ''] = pathname.split('/');
  if (!first && searchParams.get('beat')) return `track-${searchParams.get('beat')}`;
  if (first === 'beat') return `beat-${second}`;
  if (first === 'orders' && second) return 'order-sample';
  if (first === 'vault') return 'vault-sample';
  if (first === 'studio-admin' || first === 'admin') return `studio-${searchParams.get('tab') || 'overview'}`;
  return NAMED.includes(first) ? first : __STUDIO__ ? 'store' : '';
}
function fromHash(): string {
  const h = window.location.hash.slice(1);
  if (h.startsWith('beat-')) return `/beat/${h.slice(5)}`;
  if (h.startsWith('track-')) return `/?beat=${h.slice(6)}`;
  if (__STUDIO__ && h.startsWith('studio-')) return `/studio-admin?tab=${h.slice(7)}`;
  if (h === 'order-sample') return '/orders/sample?token=sample';
  if (h === 'vault-sample') return '/vault/sample';
  return NAMED.includes(h) ? `/${h}` : __STUDIO__ && h !== 'embed' && h !== 'store' ? '/studio-admin?tab=overview' : '/';
}

let url = fromHash();
(window as unknown as { previewSearch: () => string }).previewSearch = () => (url.includes('?') ? url.slice(url.indexOf('?')) : '');
window.addEventListener('hashchange', () => {
  if (toHash(url) === toHash(fromHash())) return;
  url = fromHash();
  emit();
  window.scrollTo(0, 0);
});

export function useLocation(): { path: string; params: URLSearchParams } {
  const now = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => url);
  const [path, query] = now.split('?');
  return { path: path.replace(/\/+$/, '') || '/', params: new URLSearchParams(query || '') };
}

export function navigate(to: string, options: { replace?: boolean; keepScroll?: boolean; transition?: boolean } = {}): void {
  const target = new URL(to, 'http://x');
  const samePage = target.pathname === url.split('?')[0];
  url = target.pathname + target.search;
  if (!samePage || toHash(url) !== window.location.hash.slice(1)) window.location.hash = toHash(url);
  emit();
  if (options.keepScroll) return;
  setTimeout(() => {
    const anchor = target.hash ? document.getElementById(target.hash.slice(1)) : null;
    if (anchor) anchor.scrollIntoView({ behavior: samePage ? 'smooth' : 'auto' });
    else if (!samePage || !target.hash) window.scrollTo(0, 0);
  }, 0);
}

export function replaceQuery(params: URLSearchParams): void {
  const q = params.toString();
  url = url.split('?')[0] + (q ? `?${q}` : '');
  emit();
}

export function onLinkClick(event: React.MouseEvent<HTMLAnchorElement>): void {
  if (event.defaultPrevented) return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute('href') || '/');
}
