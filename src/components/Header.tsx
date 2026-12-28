import { useState } from 'react';
import { Heart, Menu, ShoppingBag } from 'lucide-react';
import { useLocation } from '../lib/router';
import { cart, favorites, useStore } from '../lib/store';
import { openCart } from '../lib/checkout';
import { A, Mark, Sheet } from './ui';

export function Wordmark({ name }: { name: string }) {
  return (
    <A href="/" className="group inline-flex items-center gap-2.5 h-11 text-ink" aria-label={`${name}, home`}>
      <Mark size={25} className="text-accent transition-transform duration-500 group-hover:-rotate-12" />
      <span className="title text-[1.125rem]">{name}</span>
    </A>
  );
}

export function Header() {
  const { site } = useStore();
  const { path } = useLocation();
  const [open, setOpen] = useState(false);
  const favs = favorites.use().length;
  const items = cart.use().length;
  const links = [
    { href: '/#catalog', label: site.nav_catalog_label, on: path === '/' || path.startsWith('/beat/') },
    { href: '/licenses', label: site.nav_licenses_label, on: path === '/licenses' || path === '/licensing' },
    { href: '/services', label: site.nav_services_label, on: path === '/services' },
    { href: '/orders', label: site.nav_orders_label, on: path.startsWith('/orders') },
  ];
  return (
    <>
      {site.announcement_enabled === 'true' && site.announcement_text && (
        <aside aria-label="Announcement" className="no-print bg-surface border-b border-line text-sm">
          <div className="wrap py-2 flex flex-wrap justify-center gap-x-3 text-center text-ink/85">
            <span>{site.announcement_text}</span>
            {site.announcement_link_label && <A href="/#catalog" className="font-semibold text-accent hover:underline underline-offset-4 max-sm:hidden">{site.announcement_link_label}</A>}
          </div>
        </aside>
      )}
      <header className="no-print sticky top-0 z-40 bg-bg/95 border-b border-line pt-[env(safe-area-inset-top)]">
        <div className="wrap h-[var(--header)] grid grid-cols-[1fr_auto] md:grid-cols-[1fr_auto_1fr] items-center gap-4">
          <Wordmark name={site.brand_name} />
          <nav aria-label="Main" className="hidden md:flex items-center">
            {links.map((l) => (
              <A key={l.href} href={l.href} aria-current={l.on ? 'page' : undefined} className="nav-link inline-flex items-center h-11 px-3 lg:px-4 text-[0.9375rem] font-medium text-muted hover:text-ink aria-[current=page]:text-ink transition-colors">
                {l.label}
              </A>
            ))}
          </nav>
          <div className="flex items-center justify-end gap-1">
            <A href="/favorites" className="icon-btn relative" aria-label={`Favorites, ${favs} saved`}>
              <Heart size={20} strokeWidth={1.75} fill={favs ? 'var(--accent-2)' : 'none'} className={favs ? 'text-accent-2' : ''} />
            </A>
            <button type="button" className="btn btn-line btn-sm" onClick={openCart} aria-haspopup="dialog" aria-label={`Cart, ${items} ${items === 1 ? 'beat' : 'beats'}`}>
              <ShoppingBag size={17} strokeWidth={1.9} />
              <span className="max-sm:hidden">Cart</span>
              <span key={items} className={`num ${items ? 'text-accent animate-[pop_.35s_var(--ease)]' : 'text-muted'}`}>({items})</span>
            </button>
            <button type="button" className="icon-btn md:hidden -mr-2" onClick={() => setOpen(true)} aria-label="Open menu">
              <Menu size={22} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </header>
      <Sheet open={open} onClose={() => setOpen(false)} title="Menu" side="full">
        <nav aria-label="Main" className="flex flex-col">
          {links.map((l, i) => (
            <A key={l.href} href={l.href} onClick={() => setOpen(false)} style={{ '--i': i } as React.CSSProperties} className="enter display text-[2.25rem] py-3.5 border-b border-line text-ink">
              {l.label}
            </A>
          ))}
        </nav>
      </Sheet>
    </>
  );
}
