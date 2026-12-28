import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Beat, LicenseConfig } from '../types';
import { api, ApiError } from '../lib/api';
import { closeCheckout, openCheckout, usePurchase, type Purchase } from '../lib/checkout';
import { cart, checkoutSession, putInCart, removeFromCart, useStore } from '../lib/store';
import { money } from '../lib/format';
import { navigate } from '../lib/router';
import { A, Cover, Field, Sheet } from './ui';
import { Files } from './Licenses';
import { PayPalButtons } from './PayPalButtons';

interface CreatedOrder {
  orderNumber: string;
  accessToken: string;
  hostedButtonId: string;
  productTitle: string;
  productSubtitle: string;
  subtotalUsd: number;
  discountUsd: number;
  totalUsd: number;
  reservationExpiresAt?: string | null;
}

const CONTACT_KEY = 'dil0.contact';
function savedContact(): { name: string; email: string } {
  try {
    return { name: '', email: '', ...JSON.parse(sessionStorage.getItem(CONTACT_KEY) || '{}') };
  } catch {
    return { name: '', email: '' };
  }
}

function BeatSummary({ beat }: { beat: Beat }) {
  return (
    <div className="flex items-center gap-4">
      <Cover url={beat.cover_url} title={beat.title} sizes="72px" className="w-[72px]" />
      <div className="min-w-0">
        <p className="display text-[1.5rem] leading-[1.15] truncate">{beat.title}</p>
        <p className="num text-muted">{beat.bpm} BPM, {beat.musical_key}</p>
      </div>
    </div>
  );
}

function Choose({ beat }: { beat: Beat }) {
  const { licenses, site } = useStore();
  const saved = cart.use().find((c) => c.beatId === beat.id)?.license;
  if (!beat.purchasable) return <><BeatSummary beat={beat} /><p className="notice mt-6">{beat.unavailable_reason}</p></>;
  return (
    <div>
      <BeatSummary beat={beat} />
      {beat.is_reserved && <p className="notice mt-6" role="status">Another artist is checking out an exclusive license for this beat. If they do not finish, it opens again within 15 minutes.</p>}
      <div className="mt-8 grid gap-10">
        {licenses.map((l) => (
          <section key={l.slug} className="border-t border-line pt-6">
            <div className="flex items-baseline justify-between gap-4">
              <h3 className="font-semibold text-xl">{l.name}</h3>
              <p className="num text-xl font-semibold">{money(l.price_usd)}</p>
            </div>
            <p className="text-muted mt-0.5">{l.slug === 'exclusive_lease' ? site.exclusive_badge_text : site.basic_badge_text}</p>
            <Files license={l} />
            <ul className="mt-4 text-muted grid gap-1">
              <li>{l.terms.audio_streams_limit}</li>
              <li>{l.terms.distributed_copies_limit}</li>
              <li>{l.terms.license_term_years}</li>
            </ul>
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" className="btn btn-primary" disabled={beat.is_reserved} onClick={() => openCheckout({ kind: 'beat', beat, license: l.slug })}>Buy {l.name}</button>
              <button type="button" className="btn btn-line" onClick={() => (saved === l.slug ? removeFromCart(beat.id) : putInCart({ beatId: beat.id, license: l.slug }))}>
                {saved === l.slug ? 'Remove from cart' : 'Add to cart'}
              </button>
            </div>
          </section>
        ))}
      </div>
      <p className="mt-10 text-muted">All terms side by side: <A href="/licenses" onClick={closeCheckout} className="link text-ink">compare licenses</A>.</p>
    </div>
  );
}

function PaymentNotice({ order }: { order: CreatedOrder }) {
  const [tx, setTx] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/api/orders/${order.orderNumber}/payment-notice`, { body: { accessToken: order.accessToken, transactionId: tx } });
      closeCheckout();
      navigate(`/orders/${order.orderNumber}?token=${encodeURIComponent(order.accessToken)}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mt-10 border-t border-line pt-7">
      <h3 className="font-semibold text-lg">After you have paid</h3>
      <p className="mt-1.5 text-muted">PayPal emails you a receipt with a transaction ID. Enter it here so the payment can be matched to this order. Your files unlock once prod.dil0 has confirmed it.</p>
      <div className="mt-5 grid gap-4">
        <Field label="PayPal transaction ID" error={error} hint="17 letters and numbers, for example 5TY05013RG002845M">
          <input className="input num uppercase" value={tx} onChange={(e) => setTx(e.target.value)} autoComplete="off" spellCheck={false} required minLength={10} maxLength={40} />
        </Field>
        <button className="btn btn-line" disabled={busy}>{busy ? 'Sending' : 'Send transaction ID'}</button>
      </div>
    </form>
  );
}

function Checkout({ purchase }: { purchase: Exclude<Purchase, { kind: 'choose' }> }) {
  const { site, licenses, reload } = useStore();
  const license: LicenseConfig | undefined = purchase.kind === 'beat' ? licenses.find((l) => l.slug === purchase.license) : undefined;
  const price = purchase.kind === 'beat' ? license!.price_usd : purchase.service.price_usd;
  const target = purchase.kind === 'beat' ? purchase.license : purchase.service.slug;

  const [contact, setContact] = useState(savedContact);
  const [accepted, setAccepted] = useState(false);
  const [code, setCode] = useState('');
  const [discount, setDiscount] = useState<{ code: string; discountUsd: number; totalUsd: number } | null>(null);
  const [codeError, setCodeError] = useState('');
  const [order, setOrder] = useState<CreatedOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const paid = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const openOrder = useRef<CreatedOrder | null>(null);
  openOrder.current = order;

  // Closing the panel releases an exclusive hold at once instead of blocking the beat for 15 minutes.
  // With hosted buttons the customer may already have paid in the PayPal window, so that hold stays.
  useEffect(
    () => () => {
      const o = openOrder.current;
      if (o && !paid.current && site.paypal_orders_api_enabled) {
        void api(`/api/orders/${o.orderNumber}/cancel`, { body: { accessToken: o.accessToken } }).then(reload).catch(() => undefined);
      }
    },
    [],
  );
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const applyCode = async () => {
    setCodeError('');
    try {
      setDiscount(await api('/api/checkout/discount', { body: { code, target } }));
    } catch (err) {
      setDiscount(null);
      setCodeError((err as Error).message);
    }
  };

  const createOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      sessionStorage.setItem(CONTACT_KEY, JSON.stringify(contact));
    } catch {
      /* optional convenience */
    }
    try {
      const created = await api<CreatedOrder>('/api/checkout/orders', {
        body: {
          customerName: contact.name.trim(),
          customerEmail: contact.email.trim(),
          sessionToken: checkoutSession(),
          acceptedTerms: accepted,
          ...(discount ? { discountCode: discount.code } : {}),
          ...(purchase.kind === 'beat'
            ? { itemType: 'beat_license', beatId: purchase.beat.id, licenseSlug: purchase.license }
            : { itemType: 'service', serviceSlug: purchase.service.slug, serviceDetails: purchase.details }),
        },
      });
      if (purchase.kind === 'service') {
        for (const [i, item] of purchase.files.entries()) {
          setProgress(`Uploading file ${i + 1} of ${purchase.files.length}`);
          const form = new FormData();
          form.append('fileRole', item.fileRole);
          form.append('token', created.accessToken);
          form.append('file', item.file);
          await api(`/api/orders/${created.orderNumber}/service-files`, { body: form, headers: { 'x-order-token': created.accessToken } });
        }
      }
      setOrder(created);
    } catch (err) {
      setError({ message: (err as Error).message, field: err instanceof ApiError ? String(err.data.field || '') : undefined });
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const total = order?.totalUsd ?? discount?.totalUsd ?? price;
  const off = order?.discountUsd ?? discount?.discountUsd ?? 0;

  return (
    <div>
      {purchase.kind === 'beat' ? (
        <BeatSummary beat={purchase.beat} />
      ) : (
        <p className="display text-[1.75rem] leading-tight">{purchase.service.name}</p>
      )}
      <dl className="num mt-6 border-y border-line py-4 grid gap-1.5">
        <div className="flex justify-between gap-4"><dt>{purchase.kind === 'beat' ? license!.name : 'Service'}</dt><dd>{money(price)}</dd></div>
        {off > 0 && <div className="flex justify-between gap-4 text-accent"><dt>Discount {order ? '' : discount?.code}</dt><dd>-{money(off)}</dd></div>}
        <div className="flex justify-between gap-4 font-semibold text-xl"><dt>Total</dt><dd>{money(total)} USD</dd></div>
      </dl>

      <div ref={alert}>{error && <p role="alert" className="notice notice-bad mt-6">{error.message}</p>}</div>

      {!order ? (
        <form onSubmit={createOrder} className="mt-7 grid gap-5">
          <Field label="Name on the license" error={error?.field === 'customerName' ? error.message : undefined}>
            <input className="input" autoComplete="name" required minLength={2} maxLength={120} value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} />
          </Field>
          <Field label="Email" hint="Your receipt and download links go here." error={error?.field === 'customerEmail' ? error.message : undefined}>
            <input className="input" type="email" autoComplete="email" inputMode="email" required maxLength={180} value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
          </Field>
          {site.discounts_enabled && (
            <div className="flex items-start gap-3">
              <div className="flex-1">
                <Field label="Discount code (optional)" error={codeError}>
                  <input className="input uppercase" autoComplete="off" value={code} onChange={(e) => { setCode(e.target.value); setDiscount(null); setCodeError(''); }} />
                </Field>
              </div>
              <button type="button" className="btn btn-line mt-[1.85rem]" disabled={!code.trim() || Boolean(discount)} onClick={applyCode}>{discount ? 'Applied' : 'Apply'}</button>
            </div>
          )}
          <label className="flex items-start gap-3 py-1">
            <input type="checkbox" required checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="w-6 h-6 flex-none accent-[var(--accent)]" />
            <span>
              {purchase.kind === 'beat' ? (
                <>I have read the <a href="/licenses" target="_blank" rel="noopener" className="link">{license!.name} terms</a> and agree to them.</>
              ) : (
                'I agree to the delivery, revision and publishing terms shown for this service.'
              )}
            </span>
          </label>
          <button className="btn btn-primary w-full" disabled={busy}>{busy ? progress || 'Creating your order' : 'Continue to payment'}</button>
          <p className="text-sm text-muted">You pay on PayPal. This store never sees your card or PayPal login.</p>
        </form>
      ) : (
        <div className="mt-7">
          <p className="num text-muted">Order <strong className="text-ink font-semibold">{order.orderNumber}</strong></p>
          {purchase.kind === 'beat' && purchase.license === 'exclusive_lease' && (
            <p className="mt-2">This beat is held for you for 15 minutes. Nobody else can license it while you pay.</p>
          )}
          <div className="mt-5">
            <PayPalButtons
              clientId={site.paypal_client_id}
              hostedButtonId={order.hostedButtonId}
              ordersApi={site.paypal_orders_api_enabled}
              orderNumber={order.orderNumber}
              accessToken={order.accessToken}
              onError={(message) => setError(message ? { message } : null)}
              onDone={() => {
                paid.current = true;
                if (purchase.kind === 'beat') removeFromCart(purchase.beat.id);
                closeCheckout();
                navigate(`/orders/${order.orderNumber}?token=${encodeURIComponent(order.accessToken)}`);
                void reload();
              }}
            />
          </div>
          {!site.paypal_orders_api_enabled && <PaymentNotice order={order} />}
          <p className="mt-8 text-sm text-muted">Trouble paying? Write to <a className="link" href={`mailto:${site.support_email}?subject=Order%20${order.orderNumber}`}>{site.support_email}</a> and mention the order number.</p>
        </div>
      )}
    </div>
  );
}

export function PurchasePanel() {
  const purchase = usePurchase();
  if (!purchase) return null;
  const title = purchase.kind === 'choose' ? 'Choose a license' : 'Checkout';
  return (
    <Sheet open onClose={closeCheckout} title={title}>
      {purchase.kind === 'beat' && (
        <button type="button" className="btn btn-quiet -mt-3 mb-4 no-underline text-muted hover:text-ink" onClick={() => openCheckout({ kind: 'choose', beat: purchase.beat })}>
          <ArrowLeft size={18} /> Licenses
        </button>
      )}
      {purchase.kind === 'choose' ? <Choose beat={purchase.beat} /> : <Checkout key={purchase.kind === 'beat' ? purchase.license : purchase.service.slug} purchase={purchase} />}
    </Sheet>
  );
}
