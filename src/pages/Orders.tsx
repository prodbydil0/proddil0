import { useEffect, useRef, useState } from 'react';
import { Check, Download, FileText } from 'lucide-react';
import type { Order, ServiceProject, CustomerUpload } from '../types';
import { api, ApiError } from '../lib/api';
import { useStore } from '../lib/store';
import { useAsync } from '../lib/useAsync';
import { fileSize, longDate, money } from '../lib/format';
import { navigate, useLocation } from '../lib/router';
import { A, Cover, Field } from '../components/ui';
import { AUDIO_ACCEPT } from './Services';
import { Message } from './Message';

interface OrderItem {
  id: string;
  title: string;
  bpm: number;
  musical_key: string;
  cover_url: string;
  license_name: string;
  price_usd: number;
  download: { mp3_url: string; wav_url: string; zip_url: string; expires_at: string; download_count: number; max_downloads: number } | null;
}
interface OrderView {
  accessToken: string;
  order: Order & { beat_slug?: string; beat_bpm?: number; beat_key?: string; service_name?: string; needs_review: boolean };
  receipt: { receipt_number?: string } | null;
  emailReceipt: { status: string; recipient_email?: string } | null;
  items: OrderItem[];
  serviceProject: (ServiceProject & { has_deliverable: boolean }) | null;
  uploads: CustomerUpload[];
  supportEmail: string;
}

export function OrdersPage() {
  const { path, params } = useLocation();
  const number = decodeURIComponent(path.split('/')[2] || '');
  const token = params.get('token') || '';
  return number && token ? <OrderDetail key={number} number={number} token={token} /> : <Lookup number={number} />;
}

function Lookup({ number }: { number: string }) {
  const { site } = useStore();
  const [order, setOrder] = useState(number);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const orderNumber = order.trim().toUpperCase();
      const found = await api<OrderView>('/api/orders/lookup', { body: { orderNumber, email: email.trim() } });
      navigate(`/orders/${encodeURIComponent(orderNumber)}?token=${encodeURIComponent(found.accessToken)}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="wrap py-[calc(var(--section)*.6)] grid gap-10 lg:grid-cols-2 lg:gap-20">
      <div>
        <h1 className="display text-[length:var(--step-1)]">Find your order</h1>
        <p className="mt-6 text-lg text-muted prose-measure">Downloads, license, receipt and project status are all on your order page. You need the order number and the email you used at checkout.</p>
      </div>
      <form onSubmit={submit} className="grid gap-5 content-start">
        {error && <p role="alert" className="notice notice-bad">{error}</p>}
        <Field label="Order number" hint="It is in your confirmation email.">
          <input className="input num uppercase" required autoComplete="off" spellCheck={false} value={order} onChange={(e) => setOrder(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <button className="btn btn-primary sm:justify-self-start" disabled={busy}>{busy ? 'Looking' : 'Open order'}</button>
        <p className="text-muted">Lost the order number? Write to <a href={`mailto:${site.support_email}`} className="link text-ink">{site.support_email}</a>.</p>
      </form>
    </section>
  );
}

const HEADLINES: Record<string, string> = {
  pending: 'Waiting for payment',
  review: 'Your payment is being checked',
  paid: 'Thank you. It’s paid.',
  partially_refunded: 'Partly refunded',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
  failed: 'Payment failed',
};

function OrderDetail({ number, token }: { number: string; token: string }) {
  const { data, error, refresh } = useAsync(() => api<OrderView>('/api/orders/lookup', { body: { orderNumber: number, token } }), [number, token]);
  const status = data?.order.payment_status;
  const access = data?.accessToken || token;
  const tries = useRef(0);

  // While a payment is on its way, the server asks PayPal again. It stops after about two minutes.
  useEffect(() => {
    if (status !== 'pending') return;
    const timer = window.setInterval(async () => {
      if (++tries.current > 12) return window.clearInterval(timer);
      const answer = await api<{ status: string }>(`/api/orders/${encodeURIComponent(number)}/refresh`, { body: { accessToken: access } }).catch(() => null);
      if (answer && answer.status !== 'pending') refresh();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [status]);

  if (!data) {
    if (!error) return <div className="wrap py-16" aria-busy="true"><div className="skeleton h-[50vh]" /></div>;
    const denied = error instanceof ApiError && error.status < 500 && error.status !== 0;
    return (
      <Message title={denied ? 'This order link does not work' : 'The order could not load'} text={denied ? 'It may have been copied incompletely. Look the order up with its number and your email instead.' : error.message} action={denied ? { href: '/orders', label: 'Look up the order' } : undefined}>
        {!denied && <button type="button" className="btn btn-primary mt-8" onClick={refresh}>Try again</button>}
      </Message>
    );
  }

  const { order, serviceProject, uploads, items, supportEmail } = data;
  const fulfilled = order.payment_status === 'paid' || order.payment_status === 'partially_refunded';
  const link = (file: string) => `/api/orders/${encodeURIComponent(order.order_number)}/${file}?token=${encodeURIComponent(access)}`;
  const reported = order.payment_status === 'pending' && order.customer_reported_at;

  return (
    <article className="wrap py-[calc(var(--section)*.5)]">
      <header className="border-b border-line pb-8">
        <h1 className="display text-[length:var(--step-1)]">{reported ? 'Your payment is being checked' : HEADLINES[order.payment_status] || 'Order'}</h1>
        <p className="num mt-5 text-muted">Order <span className="text-ink font-medium">{order.order_number}</span>, {longDate(order.created_at)}</p>
        <Explanation order={order} email={data.emailReceipt} supportEmail={supportEmail} />
      </header>

      <div className="grid gap-12 lg:gap-20 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] pt-10">
        <div className="min-w-0 grid gap-12 content-start">
          {order.item_type === 'beat_license' && fulfilled && <Downloads items={items} license={(id) => `${link('license.pdf')}&item=${encodeURIComponent(id)}`} number={order.order_number} access={access} refresh={refresh} />}
          {serviceProject && <Project project={serviceProject} uploads={uploads} order={order} access={access} refresh={refresh} deliverable={link('deliverable')} />}
          {!fulfilled && order.item_type === 'beat_license' && order.payment_status === 'pending' && (
            <section>
              <h2 className="font-semibold text-xl">What happens next</h2>
              <p className="mt-2 text-muted prose-measure">Your MP3, WAV and ZIP appear on this page as soon as PayPal confirms the payment. You can close it and come back with the link in your email.</p>
            </section>
          )}
        </div>

        <aside className="min-w-0">
          <h2 className="title text-[1.0625rem]">{items.length > 1 ? `${items.length} beats` : 'Your order'}</h2>
          <ul className="mt-3">
            {(items.length ? items : [{ id: 'service', title: order.service_name || 'Service', license_name: '', cover_url: '', price_usd: order.subtotal_usd }]).map((i) => (
              <li key={i.id} className="flex items-center gap-3.5 py-3">
                {i.cover_url && <Cover url={i.cover_url} title={i.title} sizes="56px" className="w-14 rounded-[10px]" />}
                <div className="min-w-0 flex-1"><p className="title text-[0.9375rem] break-words">{i.title}</p>{i.license_name && <p className="text-sm text-muted">{i.license_name}</p>}</div>
                <span className="num">{money(i.price_usd)}</span>
              </li>
            ))}
          </ul>
          <dl className="num mt-3 border-t border-line">
            {order.discount_usd > 0 && <Row label={`Discount ${order.discount_code || ''}`} value={`-${money(order.discount_usd)}`} />}
            <Row label="Total" value={`${money(order.total_usd)} ${order.currency}`} />
            {Boolean(order.refunded_usd) && <Row label="Refunded" value={money(order.refunded_usd!)} />}
            {order.paid_at && <Row label="Paid" value={longDate(order.paid_at)} />}
            {order.paypal_capture_id && <Row label="PayPal transaction" value={order.paypal_capture_id} />}
            <Row label={serviceProject ? 'Customer' : 'Licensed to'} value={order.customer_name} />
            <Row label="Email" value={order.customer_email} />
          </dl>
          {fulfilled && (
            <div className="mt-6 flex flex-wrap gap-3">
              <a href={link('receipt.pdf')} className="btn btn-line"><FileText size={18} /> Receipt PDF</a>
              {order.item_type === 'beat_license' && <a href={link('receipt.html')} target="_blank" rel="noopener" className="btn btn-line">View receipt</a>}
            </div>
          )}
          <p className="mt-8 text-muted">Something wrong? Write to <a className="link text-ink" href={`mailto:${supportEmail}?subject=${encodeURIComponent(`Order ${order.order_number}`)}`}>{supportEmail}</a>.</p>
        </aside>
      </div>
    </article>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-6 py-3 border-b border-line"><dt className="text-muted flex-none">{label}</dt><dd className="text-right min-w-0 break-words">{value}</dd></div>
);

function Explanation({ order, email, supportEmail }: { order: OrderView['order']; email: OrderView['emailReceipt']; supportEmail: string }) {
  const text = {
    pending: order.customer_reported_at
      ? `Your transaction ID ${order.customer_reported_tx || ''} arrived. Files unlock when prod.dil0 has matched it with PayPal. You get an email then.`
      : 'PayPal has not confirmed a payment for this order yet. This page checks again on its own.',
    review: `PayPal reported a payment that needs a manual check before files can be released. You do not need to pay again. Questions go to ${supportEmail}.`,
    paid: email?.status === 'sent' ? `Your receipt and links were also sent to ${order.customer_email}.` : 'Save this page. The link always brings you back to your files.',
    partially_refunded: 'Part of the payment was returned to your PayPal account. Your license and files stay active.',
    refunded: 'The payment was returned to your PayPal account. The license and its downloads have ended.',
    cancelled: 'This order was closed without a payment. You can start again from the beat page.',
    failed: 'PayPal declined the payment and nothing was charged. You can start again with another payment method.',
  }[order.payment_status];
  return <p role="status" className="mt-3 text-lg prose-measure">{text}</p>;
}

function Downloads({ items, license, number, access, refresh }: { items: OrderItem[]; license: (itemId: string) => string; number: string; access: string; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = (i: OrderItem) => Boolean(i.download && new Date(i.download.expires_at) > new Date() && i.download.download_count < i.download.max_downloads);
  const anyClosed = items.some((i) => !open(i));
  const first = items.find(open)?.download;
  const renew = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/api/orders/${encodeURIComponent(number)}/regenerate-download`, { body: { accessToken: access, token: access } });
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <section>
      <h2 className="title text-[1.25rem]">Your files</h2>
      <ul className="mt-5 grid gap-5">
        {items.map((i) => (
          <li key={i.id} className="card p-4 sm:p-5">
            <div className="flex items-center gap-4">
              <Cover url={i.cover_url} sizes="72px" className="w-[72px] rounded-[10px]" />
              <div className="min-w-0 flex-1">
                <h3 className="title text-[1.0625rem] break-words">{i.title}</h3>
                <p className="num text-sm text-muted">{i.bpm} BPM · {i.musical_key}</p>
                <p className="text-sm text-muted">{i.license_name}</p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {open(i) && ([['MP3', i.download!.mp3_url], ['WAV', i.download!.wav_url], ['ZIP', i.download!.zip_url]] as const).map(([name, url]) => (
                <a key={name} href={url} className="btn btn-primary" aria-label={`Download ${name} of ${i.title}`}><Download size={17} />{name === 'ZIP' ? 'Everything' : name}</a>
              ))}
              <a href={license(i.id)} className="btn btn-line" aria-label={`License agreement for ${i.title}`}><FileText size={17} />License</a>
            </div>
            {open(i) ? <p className="mt-3 text-sm text-muted">Everything is a ZIP with the untagged MP3, WAV and stems.</p> : <p className="mt-3 text-muted">These download links have run out. Your license has not.</p>}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="notice notice-bad mt-4">{error}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2">
        {first && <p className="text-sm text-muted">Links work until {longDate(first.expires_at)}, up to {first.max_downloads} downloads per beat.</p>}
        <button type="button" className={anyClosed ? 'btn btn-primary' : 'btn btn-quiet text-sm'} disabled={busy} onClick={renew}>{busy ? 'Creating links' : 'Create new links'}</button>
      </div>
    </section>
  );
}

const STAGES = ['Payment Confirmed', 'In Progress', 'Ready for Delivery', 'Completed'] as const;
const STAGE_TEXT = ['Paid', 'In progress', 'Ready', 'Completed'];
const stageOf = (status: string) => ({ 'Payment Confirmed': 0, 'Awaiting Customer Files': 0, 'In Progress': 1, 'Revision Requested': 1, 'Ready for Delivery': 2, Delivered: 2, Completed: 3 })[status] ?? -1;

function Project({ project, uploads, order, access, refresh, deliverable }: { project: NonNullable<OrderView['serviceProject']>; uploads: CustomerUpload[]; order: OrderView['order']; access: string; refresh: () => void; deliverable: string }) {
  const [role, setRole] = useState('vocal_stems');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const stage = stageOf(project.status);
  const sent = uploads.filter((u) => u.uploaded_by !== 'admin');
  const open = !['Completed', 'Cancelled', 'Refunded'].includes(project.status) && !['refunded', 'cancelled'].includes(order.payment_status);
  const send = async (list: FileList | null) => {
    const files = Array.from(list || []);
    setError('');
    try {
      for (const [i, file] of files.entries()) {
        setBusy(`Uploading ${i + 1} of ${files.length}`);
        const form = new FormData();
        form.append('fileRole', role);
        form.append('token', access);
        form.append('file', file);
        await api(`/api/orders/${encodeURIComponent(order.order_number)}/service-files`, { body: form, headers: { 'x-order-token': access } });
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy('');
    if (files.length) refresh();
  };
  return (
    <section className="grid gap-10">
      <div>
        <h2 className="font-semibold text-xl">Project status: {project.status}</h2>
        {stage >= 0 && (
          <ol className="mt-5 grid grid-cols-4 gap-2">
            {STAGES.map((s, i) => (
              <li key={s} aria-current={i === stage ? 'step' : undefined} className={`border-t-2 pt-2.5 text-sm sm:text-base flex items-center gap-1.5 ${i <= stage ? 'border-accent text-ink' : 'border-line text-muted'}`}>
                {i < stage && <Check size={16} className="max-sm:hidden" />}{STAGE_TEXT[i]}
              </li>
            ))}
          </ol>
        )}
        {project.status === 'Awaiting Customer Files' && <p className="notice mt-5">Work starts when your audio files are here. Add them below.</p>}
        {project.admin_notes && <div className="mt-6"><h3 className="font-medium">Note from prod.dil0</h3><p className="mt-1 whitespace-pre-wrap prose-measure">{project.admin_notes}</p></div>}
        {project.has_deliverable && <a href={deliverable} className="btn btn-primary mt-6"><Download size={18} /> Download finished work</a>}
      </div>
      <div>
        <h3 className="font-semibold text-lg">Files you sent</h3>
        {sent.length > 0 ? (
          <ul className="mt-3 border-t border-line">
            {sent.map((u) => <li key={u.id} className="flex gap-4 py-3 border-b border-line"><span className="flex-1 truncate">{u.original_filename}</span><span className="num text-muted">{fileSize(u.size_bytes)}</span></li>)}
          </ul>
        ) : <p className="mt-2 text-muted">Nothing yet.</p>}
        {open && (
          <div className="mt-5 flex flex-wrap items-end gap-3">
            <label className="block"><span className="field-label">Type</span>
              <select className="input" value={role} onChange={(e) => setRole(e.target.value)}><option value="vocal_stems">Vocals</option><option value="instrumental">Instrumental</option><option value="reference">Reference</option></select>
            </label>
            <label className={`btn btn-line focus-within:outline-2 focus-within:outline-accent ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
              {busy || 'Add files'}
              <input type="file" multiple accept={AUDIO_ACCEPT} className="visually-hidden" disabled={Boolean(busy)} onChange={(e) => { void send(e.target.files); e.target.value = ''; }} />
            </label>
          </div>
        )}
        {error && <p role="alert" className="notice notice-bad mt-4">{error}</p>}
      </div>
      <p><A href="/services" className="btn btn-quiet">All services</A></p>
    </section>
  );
}
