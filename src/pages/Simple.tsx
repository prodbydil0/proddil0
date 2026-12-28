import { cart, favorites, removeFromCart, useStore } from '../lib/store';
import { openCheckout } from '../lib/checkout';
import { money } from '../lib/format';
import { BeatList } from '../components/Catalog';
import { LicenseComparison } from '../components/Licenses';
import { A, Cover } from '../components/ui';
import { Message } from './Message';

export function LicensesPage() {
  const { site } = useStore();
  return (
    <section className="bg-ink text-bg [--accent:var(--bg)]">
      <div className="wrap py-[calc(var(--section)*.6)]">
        <h1 className="display text-[length:var(--step-1)] max-w-[16ch]">{site.licenses_headline}</h1>
        <p className="mt-6 text-lg prose-measure">Every order comes with a PDF agreement that carries your name, the beat and these terms. The version you buy never changes afterwards, even if the store updates its licenses.</p>
        <div className="mt-14"><LicenseComparison full /></div>
        <A href="/#beats" className="btn mt-12 bg-bg text-ink hover:opacity-85">Choose a beat</A>
      </div>
    </section>
  );
}

export function FavoritesPage() {
  const { beats } = useStore();
  const ids = favorites.use();
  const list = ids.map((id) => beats.find((b) => b.id === id)).filter((b) => b !== undefined).reverse();
  if (!list.length) {
    return <Message title="No favorites yet" text="Tap the heart on a beat to keep it here. Favorites are stored in this browser only." action={{ href: '/#beats', label: 'Browse beats' }} />;
  }
  return (
    <section className="wrap py-[calc(var(--section)*.5)]">
      <h1 className="display text-[length:var(--step-1)]">Favorites</h1>
      <p className="mt-4 text-muted">Stored in this browser only.</p>
      <div className="mt-10"><BeatList beats={list} /></div>
    </section>
  );
}

export function CartPage() {
  const { beats, licenses } = useStore();
  const items = cart.use().map((c) => ({ ...c, beat: beats.find((b) => b.id === c.beatId), config: licenses.find((l) => l.slug === c.license) }));
  if (!items.length) {
    return <Message title="Your cart is empty" text="Add a license from any beat. It waits here until you are ready." action={{ href: '/#beats', label: 'Browse beats' }} />;
  }
  return (
    <section className="wrap py-[calc(var(--section)*.5)]">
      <h1 className="display text-[length:var(--step-1)]">Cart</h1>
      <p className="mt-4 text-lg text-muted prose-measure">Each license is its own agreement and its own order, so you check out one at a time. A beat in the cart is not held for you.</p>
      <ul className="mt-10 border-t border-line">
        {items.map(({ beat, config, beatId, license }) => (
          <li key={beatId} className="border-b border-line py-5 grid gap-x-5 gap-y-4 grid-cols-[72px_1fr] md:grid-cols-[88px_1fr_auto] items-center">
            {beat ? <Cover url={beat.cover_url} title={beat.title} sizes="88px" className="w-full" /> : <div className="aspect-square bg-raised rounded-theme" />}
            <div className="min-w-0">
              {beat ? <A href={`/beat/${beat.slug}`} className="display block text-[1.5rem] leading-[1.15] truncate hover:text-accent">{beat.title}</A> : <p className="font-semibold">No longer available</p>}
              <p className="text-muted">{beat ? <>{config?.name}, <span className="num text-ink">{config && money(config.price_usd)}</span></> : 'This beat was sold or taken down.'}</p>
              {beat && !beat.purchasable && <p className="text-danger">{beat.unavailable_reason}</p>}
            </div>
            <div className="flex gap-3 max-md:col-span-2">
              {beat?.purchasable && <button type="button" className="btn btn-primary max-md:flex-1" onClick={() => openCheckout({ kind: 'beat', beat, license })}>Check out</button>}
              <button type="button" className="btn btn-line max-md:flex-1" onClick={() => removeFromCart(beatId)} aria-label={`Remove ${beat?.title || 'unavailable beat'}`}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
