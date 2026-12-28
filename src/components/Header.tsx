import { useState } from 'react';
import { Heart, Menu, ShoppingBag } from 'lucide-react';
import { useLocation } from '../lib/router';
import { cart, favorites, useStore } from '../lib/store';
import { A, Mark, Sheet } from './ui';

export function Wordmark({ name }: { name: string }) {
  return (
    <A href="/" className="inline-flex items-center gap-2.5 h-11 text-ink" aria-label={`${name}, home`}>
      <Mark size={26} />
      <span className="font-semibold text-[1.0625rem] tracking-[-0.02em]">{name}</span>
    </A>
  );
}

function Counter({ n }: { n: number }) {
  return n ? <span className="num absolute top-1 right-0.5 min-w-[17px] h-[17px] px-1 grid place-items-center rounded-full bg-accent text-on-accent text-[11px] font-semibold leading-none">{n}</span> : null;
}

export function Header() {
  const { site } = useStore();
  const { path } = useLocation();
  const [open, setOpen] = useState(false);
  const favs = favorites.use().length;
  const items = cart.use().length;
  const links = [
    { href: '/#beats', label: site.nav_catalog_label, on: path === '/' || path.startsWith('/beat/') },
    { href: '/licenses', label: site.nav_licenses_label, on: path === '/licenses' },
    { href: '/services', label: site.nav_services_label, on: path === '/services' },
    { href: '/orders', label: site.nav_orders_label, on: path.startsWith('/orders') },
  ];
  return (
    <header className="no-print sticky top-0 z-40 bg-bg border-b border-line pt-[env(safe-area-inset-top)]">
      {site.announcement_enabled === 'true' && site.announcement_text && (
        <div className="bg-ink text-bg text-sm">
          <div className="wrap py-2 flex flex-wrap justify-center gap-x-4 text-center">
            <span>{site.announcement_text}</span>
            {site.announcement_link_label && <A href="/#beats" className="font-semibold underline underline-offset-4">{site.announcement_link_label}</A>}
          </div>
        </div>
      )}
      <div className="wrap h-[var(--header)] flex items-center justify-between gap-4">
        <Wordmark name={site.brand_name} />
        <nav aria-label="Main" className="hidden md:flex items-center gap-1 lg:gap-3">
          {links.map((l) => (
            <A key={l.href} href={l.href} aria-current={l.on ? 'page' : undefined} className="relative inline-flex items-center h-11 px-3 text-[0.9375rem] text-muted hover:text-ink aria-[current=page]:text-ink transition-colors">
              {l.label}
            </A>
          ))}
        </nav>
        <div className="flex items-center -mr-2.5">
          <A href="/favorites" className="icon-btn relative" aria-label={`Favorites, ${favs} saved`}>
            <Heart size={20} strokeWidth={1.75} />
            <Counter n={favs} />
          </A>
          <A href="/cart" className="icon-btn relative" aria-label={`Cart, ${items} ${items === 1 ? 'license' : 'licenses'}`}>
            <ShoppingBag size={20} strokeWidth={1.75} />
            <Counter n={items} />
          </A>
          <button type="button" className="icon-btn md:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu size={22} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title="Menu" side="full">
        <nav aria-label="Main" className="flex flex-col">
          {links.map((l) => (
            <A key={l.href} href={l.href} onClick={() => setOpen(false)} className="display text-[3.25rem] py-2.5 text-ink">
              {l.label}
            </A>
          ))}
        </nav>
      </Sheet>
    </header>
  );
}
