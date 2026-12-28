import { favorites, useStore } from '../lib/store';
import { CartView } from '../components/CartView';
import { BeatList } from '../components/Catalog';
import { LicenseComparison } from '../components/Licenses';
import { A } from '../components/ui';
import { Message } from './Message';

export function LicensesPage() {
  const { site } = useStore();
  return (
    <section>
      <div className="wrap py-[calc(var(--section)*.7)]">
        <h1 className="display text-[length:var(--step-1)] max-w-[16ch]">{site.licenses_headline}</h1>
        <p className="mt-6 text-lg text-muted prose-measure">Every order comes with a PDF agreement that carries your name, the beat and these terms. The version you buy never changes afterwards, even if the store updates its licenses.</p>
        <div className="mt-14"><LicenseComparison full /></div>
        <A href="/#catalog" className="btn btn-primary mt-12">Choose a beat</A>
      </div>
    </section>
  );
}

export function FavoritesPage() {
  const { beats } = useStore();
  const ids = favorites.use();
  const list = ids.map((id) => beats.find((b) => b.id === id)).filter((b) => b !== undefined).reverse();
  if (!list.length) {
    return <Message title="No favorites yet" text="Tap the heart on a beat to keep it here. Favorites are stored in this browser only." action={{ href: '/#catalog', label: 'Browse beats' }} />;
  }
  return (
    <section className="wrap py-[calc(var(--section)*.5)]">
      <h1 className="display text-[length:var(--step-1)]">Favorites</h1>
      <p className="mt-4 text-muted">Stored in this browser only.</p>
      <div className="mt-10"><BeatList beats={list} /></div>
    </section>
  );
}

/** The same cart as in the drawer, on a page of its own for old links and bookmarks. */
export function CartPage() {
  return (
    <section className="wrap max-w-[760px] py-[calc(var(--section)*.6)]">
      <h1 className="display text-[length:var(--step-1)] mb-10">Your cart</h1>
      <CartView />
    </section>
  );
}
