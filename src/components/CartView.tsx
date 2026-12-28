import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Beat, LicenseConfig } from '../types';
import { api } from '../lib/api';
import { closeCheckout, openCheckout } from '../lib/checkout';
import { cart, promo, putInCart, removeFromCart, useStore, type CartItem, type LicenseSlug } from '../lib/store';
import { money } from '../lib/format';
import { navigate } from '../lib/router';
import { useAsync } from '../lib/useAsync';
import { Cover, Field } from './ui';

export interface Quote { code: string; subtotalUsd: number; discountUsd: number; totalUsd: number }

/** Asks the server what a promo code is worth for these licenses. The browser never decides a price. */
export function useQuote(licenses: LicenseSlug[], enabled: boolean) {
  const code = promo.use();
  const { data, error } = useAsync<Quote | null>(
    () => (enabled && code && licenses.length ? api<Quote>('/api/checkout/discount', { body: { code, items: licenses.map((licenseSlug, i) => ({ beatId: String(i), licenseSlug })) } }) : Promise.resolve(null)),
    [code, licenses.join(), enabled],
  );
  return { quote: code && enabled && !error ? data : null, error: code && enabled ? error?.message || '' : '' };
}

export function PromoField({ quote, error }: { quote: Quote | null; error: string }) {
  const code = promo.use();
  const [text, setText] = useState(code);
  const [open, setOpen] = useState(Boolean(code));
  if (!open) return <button type="button" className="btn btn-quiet justify-self-start text-[0.9375rem]" onClick={() => setOpen(true)}>I have a promo code</button>;
  // Not a <form>, because this sits inside the checkout form. Enter applies the code there too.
  return (
    <div className="flex items-start gap-2.5">
      <div className="flex-1">
        <Field label="Promo code" error={error} hint={quote ? `${quote.code} takes ${money(quote.discountUsd)} off.` : undefined}>
          <input className="input num uppercase" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); promo.set(text.trim()); } }} />
        </Field>
      </div>
      {code && code === text.trim()
        ? <button type="button" className="btn btn-line mt-[1.8rem] min-h-12" onClick={() => { promo.set(''); setText(''); }}>Remove</button>
        : <button type="button" className="btn btn-line mt-[1.8rem] min-h-12" disabled={!text.trim()} onClick={() => promo.set(text.trim())}>Apply</button>}
    </div>
  );
}

export function Totals({ rows, discount, code, total }: { rows: Array<[string, number]>; discount: number; code?: string; total: number }) {
  return (
    <dl className="grid gap-1.5">
      {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-4 text-muted"><dt>{label}</dt><dd className="num">{money(value)}</dd></div>)}
      {discount > 0 && <div className="flex justify-between gap-4 text-accent"><dt>Discount{code ? <span className="num"> {code}</span> : ''}</dt><dd className="num">-{money(discount)}</dd></div>}
      <div className="flex justify-between gap-4 font-semibold text-xl mt-1"><dt>Total</dt><dd className="num">{money(total)}</dd></div>
    </dl>
  );
}

type Filled = CartItem & { beat?: Beat; config?: LicenseConfig };

function CartRow({ item: { beat, config, beatId, license } }: { item: Filled }) {
  const { licenses, site } = useStore();
  const short = (slug: string) => (slug === 'exclusive_lease' ? site.exclusive_button_prefix : site.basic_button_prefix);
  return (
    <li className="flex gap-4 py-4 border-b border-line animate-[fade_.3s]">
      {beat ? <Cover url={beat.cover_url} sizes="76px" className="w-[76px] h-[76px] flex-none rounded-[10px]" /> : <div className="w-[76px] h-[76px] flex-none bg-raised rounded-[10px]" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="title truncate">{beat?.title || 'No longer available'}</p>
            {beat ? <p className="num text-[0.8125rem] text-muted">{beat.bpm} BPM · {beat.musical_key}</p> : <p className="text-sm text-muted">This beat was sold or taken down.</p>}
          </div>
          {beat && config && <span className="num font-medium">{money(config.price_usd)}</span>}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          {beat?.purchasable ? (
            <div role="group" aria-label={`License for ${beat.title}`} className="flex rounded-[9px] border border-line p-0.5">
              {licenses.map((l) => (
                <button key={l.slug} type="button" aria-pressed={license === l.slug} onClick={() => putInCart({ beatId, license: l.slug })} className="h-9 px-3 rounded-[7px] text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink aria-pressed:bg-raised aria-pressed:text-ink">{short(l.slug)}</button>
              ))}
            </div>
          ) : <p className="text-sm text-danger">{beat?.unavailable_reason}</p>}
          <button type="button" className="icon-btn" aria-label={`Remove ${beat?.title || 'unavailable beat'}`} onClick={() => removeFromCart(beatId)}><Trash2 size={18} strokeWidth={1.75} /></button>
        </div>
      </div>
    </li>
  );
}

export function CartView() {
  const { beats, licenses, site } = useStore();
  const items: Filled[] = cart.use().map((c) => ({ ...c, beat: beats.find((b) => b.id === c.beatId), config: licenses.find((l) => l.slug === c.license) }));
  const ready = items.filter((i): i is Required<Filled> => Boolean(i.beat?.purchasable && !i.beat.is_reserved && i.config));
  const { quote, error } = useQuote(ready.map((i) => i.license), site.discounts_enabled);
  const subtotal = ready.reduce((sum, i) => sum + i.config.price_usd, 0);
  // Hosted PayPal buttons have one fixed price each, so without the Orders API a cart is paid beat by beat.
  const together = site.paypal_orders_api_enabled || ready.length < 2;

  if (!items.length) {
    return (
      <div className="py-14 text-center">
        <p className="display text-[length:var(--step-2)]">Nothing in here yet</p>
        <p className="mt-3 text-muted">Add a beat and it waits here until you are ready.</p>
        <button type="button" className="btn btn-primary mt-7" onClick={() => { closeCheckout(); navigate('/#catalog'); }}>Browse beats</button>
      </div>
    );
  }
  return (
    <div>
      <ul className="-mt-4">{items.map((i) => <CartRow key={i.beatId} item={i} />)}</ul>
      {together ? (
        <div className="mt-6 grid gap-5">
          {site.discounts_enabled && ready.length > 0 && <PromoField quote={quote} error={error} />}
          <Totals rows={ready.length > 1 || quote ? [['Subtotal', subtotal]] : []} discount={quote?.discountUsd || 0} code={quote?.code} total={quote?.totalUsd ?? subtotal} />
          <button type="button" className="btn btn-primary min-h-[52px]" disabled={!ready.length} onClick={() => openCheckout({ kind: 'beats', from: 'cart', lines: ready.map((i) => ({ beat: i.beat, license: i.license })) })}>
            Check out {ready.length > 1 ? `${ready.length} beats` : ''}
          </button>
          {ready.length < items.length && <p className="text-sm text-muted">Beats that cannot be bought right now are left out of the total.</p>}
        </div>
      ) : (
        <div className="mt-6 grid gap-2.5">
          <p className="text-muted">Payment runs through PayPal one beat at a time right now. Pick where to start, the rest stays in your cart.</p>
          {ready.map((i) => <button key={i.beatId} type="button" className="btn btn-line justify-between" onClick={() => openCheckout({ kind: 'beats', from: 'cart', lines: [{ beat: i.beat, license: i.license }] })}><span className="truncate">Check out {i.beat.title}</span><span className="num">{money(i.config.price_usd)}</span></button>)}
        </div>
      )}
      <p className="mt-6 text-sm text-muted">A beat in the cart is not held for you. Someone else can still take the exclusive.</p>
    </div>
  );
}
