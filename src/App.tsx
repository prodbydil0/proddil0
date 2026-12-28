import { Component, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { Beat, LicenseConfig, PublicSiteConfig, ServiceConfig } from './types';
import { api } from './lib/api';
import { applyTheme } from './lib/theme';
import { StoreContext, visitorId } from './lib/store';
import { useLocation } from './lib/router';
import { closeCheckout } from './lib/checkout';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { PlayerBar } from './components/PlayerBar';
import { TrackDrawer } from './components/TrackDrawer';
import { Home } from './pages/Home';
import { Message } from './pages/Message';

const BeatPage = lazy(() => import('./pages/BeatPage').then((m) => ({ default: m.BeatPage })));
const PurchasePanel = lazy(() => import('./components/PurchasePanel').then((m) => ({ default: m.PurchasePanel })));
const LicensesPage = lazy(() => import('./pages/Simple').then((m) => ({ default: m.LicensesPage })));
const FavoritesPage = lazy(() => import('./pages/Simple').then((m) => ({ default: m.FavoritesPage })));
const CartPage = lazy(() => import('./pages/Simple').then((m) => ({ default: m.CartPage })));
const ServicesPage = lazy(() => import('./pages/Services').then((m) => ({ default: m.ServicesPage })));
const OrdersPage = lazy(() => import('./pages/Orders').then((m) => ({ default: m.OrdersPage })));
const VaultPage = lazy(() => import('./pages/VaultPage').then((m) => ({ default: m.VaultPage })));
const AdminApp = lazy(() => import('./admin/AdminApp'));

interface Loaded { site: PublicSiteConfig; licenses: LicenseConfig[]; services: ServiceConfig[]; beats: Beat[] }

async function loadStore(): Promise<Loaded> {
  const [config, list] = await Promise.all([api<Omit<Loaded, 'beats'>>('/api/config'), api<Beat[] | { beats: Beat[] }>('/api/beats')]);
  return { ...config, beats: Array.isArray(list) ? list : list.beats };
}

export default function App() {
  const { path } = useLocation();
  if (/^\/(studio-admin|admin)(\/|$)/.test(path)) return <Boundary><Suspense fallback={<Loading />}><AdminApp /></Suspense></Boundary>;
  return <Store path={path} />;
}

function Store({ path }: { path: string }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      const next = await loadStore();
      applyTheme(next.site);
      setData(next);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => void reload(), [reload]);

  // Live preview inside the admin: unsaved settings arrive from the parent window of the same site.
  useEffect(() => {
    if (window.parent === window) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.type !== 'dil0-preview') return;
      setData((d) => {
        if (!d) return d;
        const site = { ...d.site, ...e.data.settings };
        applyTheme(site);
        return { ...d, site };
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(() => {
    if (data && window.parent !== window) window.parent.postMessage({ type: 'dil0-preview-ready' }, window.location.origin);
  }, [Boolean(data)]);

  // Reservations and sold beats change while a tab stays open.
  useEffect(() => {
    let last = Date.now();
    const onFocus = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
      last = Date.now();
      void reload();
    };
    document.addEventListener('visibilitychange', onFocus);
    return () => document.removeEventListener('visibilitychange', onFocus);
  }, [reload]);

  const isVault = path.startsWith('/vault/');
  const beat = data?.beats.find((b) => path === `/beat/${b.slug}`);
  useEffect(() => {
    if (!data) return;
    const brand = data.site.brand_name;
    const titles: Record<string, string> = { '/licenses': 'Beat licenses', '/licensing': 'Beat licenses', '/services': 'Mixing, mastering and custom beats', '/orders': 'Find your order', '/favorites': 'Favorites', '/cart': 'Cart' };
    document.title = path === '/' ? `${brand} | ${data.site.tagline}` : `${beat ? `${beat.title}, ${beat.bpm} BPM ${beat.musical_key}` : isVault ? 'Private' : path.startsWith('/orders/') ? 'Your order' : titles[path] || 'Not found'} | ${brand}`;
  }, [path, beat?.id, Boolean(data)]);

  useEffect(() => {
    closeCheckout();
    if (isVault || window.parent !== window) return; // private rooms and admin previews are not store traffic
    const width = window.innerWidth;
    const report = (heartbeat: boolean) =>
      void api('/api/analytics/visit', {
        body: { sessionId: visitorId(), pagePath: path.startsWith('/orders') ? '/orders' : path, referrer: document.referrer.slice(0, 300), deviceType: width < 768 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop', heartbeat },
      }).catch(() => undefined);
    report(false);
    // Someone who listens for ten minutes on one page is still here.
    const beat = window.setInterval(() => document.visibilityState === 'visible' && report(true), 120_000);
    return () => window.clearInterval(beat);
  }, [path]);

  if (!data) {
    if (!error) return <Loading />;
    return (
      <main className="wrap py-[18vh]">
        <h1 className="display text-[length:var(--step-1)]">The store is not answering</h1>
        <p role="alert" className="mt-5 text-lg text-muted">{error}</p>
        <button type="button" className="btn btn-primary mt-8" onClick={() => { setError(''); void reload(); }}>Try again</button>
      </main>
    );
  }

  const store = { ...data, reload };
  if (isVault) {
    return (
      <StoreContext.Provider value={store}>
        <Boundary><Suspense fallback={<Loading />}><VaultPage token={decodeURIComponent(path.split('/')[2] || '')} /></Suspense></Boundary>
        <PlayerBar />
      </StoreContext.Provider>
    );
  }
  return (
    <StoreContext.Provider value={store}>
      <a href="#main" className="visually-hidden focus:not-sr-only focus:fixed focus:z-[60] focus:left-3 focus:top-3 focus:w-auto focus:h-auto focus:[clip-path:none] btn btn-primary">Skip to content</a>
      <Header />
      <main id="main" tabIndex={-1} className="outline-none min-h-[70svh]">
        <Boundary key={path}>
          <Suspense fallback={<div className="min-h-svh" aria-busy="true" />}>
            <Page path={path} />
          </Suspense>
        </Boundary>
      </main>
      <Footer />
      <PlayerBar />
      <TrackDrawer />
      <Suspense fallback={null}><PurchasePanel /></Suspense>
    </StoreContext.Provider>
  );
}

function Page({ path }: { path: string }) {
  if (path === '/') return <Home />;
  if (path.startsWith('/beat/')) return <BeatPage slug={decodeURIComponent(path.slice(6))} />;
  if (path === '/licenses' || path === '/licensing') return <LicensesPage />;
  if (path === '/services') return <ServicesPage />;
  if (path === '/orders' || path.startsWith('/orders/')) return <OrdersPage />;
  if (path === '/favorites') return <FavoritesPage />;
  if (path === '/cart') return <CartPage />;
  return <Message title="Nothing here" text="This page does not exist, or it has moved." action={{ href: '/', label: 'Go to the store' }} />;
}

const Loading = () => <div className="min-h-svh" aria-busy="true"><span className="visually-hidden" role="status">Loading</span></div>;

/** A crash in one page must not take the player or the header down with it. */
class Boundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="wrap py-[12vh]">
        <p role="alert" className="text-lg">This page ran into a problem.</p>
        <button type="button" className="btn btn-primary mt-6" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
