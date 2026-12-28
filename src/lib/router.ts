import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { prefersReducedMotion } from './theme';

/** A small history router. The store has ten routes, so a routing library would only add weight. */
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const snapshot = () => window.location.pathname + window.location.search;

window.addEventListener('popstate', emit);

export function useLocation(): { path: string; params: URLSearchParams } {
  const url = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    snapshot,
    () => '/',
  );
  const [path, query] = url.split('?');
  return { path: path.replace(/\/+$/, '') || '/', params: new URLSearchParams(query || '') };
}

export function navigate(to: string, options: { replace?: boolean; keepScroll?: boolean; transition?: boolean } = {}): void {
  const target = new URL(to, window.location.origin);
  const samePage = target.pathname === window.location.pathname;
  const apply = () => {
    window.history[options.replace ? 'replaceState' : 'pushState'](null, '', target.pathname + target.search + target.hash);
    flushSync(emit);
    if (options.keepScroll) return;
    const anchor = target.hash ? document.getElementById(target.hash.slice(1)) : null;
    if (anchor) anchor.scrollIntoView({ behavior: samePage && !prefersReducedMotion() ? 'smooth' : 'auto' });
    else if (!samePage || target.hash === '') window.scrollTo(0, 0);
  };
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (options.transition && doc.startViewTransition && !prefersReducedMotion()) {
    doc.startViewTransition(apply).finished.catch(() => undefined);
  } else apply();
}

/** Rewrites the query string without a new history entry, so typing in the search box does not fill the back button. */
export function replaceQuery(params: URLSearchParams): void {
  const q = params.toString();
  window.history.replaceState(null, '', window.location.pathname + (q ? `?${q}` : ''));
  emit();
}

export function onLinkClick(event: React.MouseEvent<HTMLAnchorElement>): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const href = event.currentTarget.getAttribute('href') || '';
  if (!href.startsWith('/') || href.startsWith('/api/')) return;
  event.preventDefault();
  navigate(href);
}
