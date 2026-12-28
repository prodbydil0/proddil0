import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { SERVICE_ORDER_STATUSES, type CustomerUpload, type EmailDeliveryLog, type Order, type ServiceProject } from '../types';
import { useAsync } from '../lib/useAsync';
import { fileSize, money } from '../lib/format';
import { Field, Sheet } from '../components/ui';
import { Confirm, fromLocalInput, Loadable, PageHead, Section, Table, Tag, toLocalInput, useAdmin, when } from './kit';

export const STATUS_LABEL: Record<string, string> = { pending: 'Not paid', paid: 'Paid', review: 'Needs a check', failed: 'Failed', refunded: 'Refunded', partially_refunded: 'Partly refunded', cancelled: 'Cancelled' };
export const STATUS_TONE: Record<string, string> = { paid: 'good', partially_refunded: 'good', review: 'bad', failed: 'bad' };
type AdminOrder = Order & { receipt_number?: string; item_count?: number };
/** A cart order lists its beats in beat_title, separated by commas. */
const itemOf = (o: AdminOrder) => ((o.item_count || 0) > 1 ? `${o.item_count} beats: ${o.beat_title}` : o.beat_title ? `${o.beat_title}, ${o.license_name}` : o.service_slug === 'mix_master' ? 'Mix & Master' : 'Custom beat');

export function Orders() {
  const { call, download } = useAdmin();
  const orders = useAsync(() => call<{ orders: AdminOrder[] }>('/orders'), []);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<AdminOrder | null>(null);
  return (
    <>
      <PageHead title="Orders"><button type="button" className="btn btn-line" onClick={() => download('/export/orders.csv', 'orders.csv')}><Download size={18} /> Export CSV</button></PageHead>
      <Loadable state={orders}>{({ orders: all }) => {
        const shown = all.filter((o) => (!status || o.payment_status === status) && `${o.order_number} ${o.customer_name} ${o.customer_email} ${itemOf(o)} ${o.paypal_capture_id || ''}`.toLowerCase().includes(q.toLowerCase()));
        return (
          <>
            <div className="flex flex-wrap gap-3 mb-4">
              <input type="search" className="input sm:max-w-[340px]" placeholder="Order, name, email or PayPal ID" aria-label="Find an order" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input sm:max-w-[200px]" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Every status</option>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </div>
            <Table head={['Order', 'Item', 'Customer', 'Amount', 'Status', 'Date', '']} count={shown.length} empty={all.length ? 'No order matches.' : 'No orders yet.'}>
              {shown.map((o) => (
                <tr key={o.id}>
                  <td className="num font-medium whitespace-nowrap">{o.order_number}{o.is_demo ? <span className="text-muted"> (test)</span> : null}</td>
                  <td className="min-w-[180px]">{itemOf(o)}</td><td><span className="block">{o.customer_name}</span><span className="text-sm text-muted">{o.customer_email}</span></td>
                  <td className="num">{money(o.total_usd)}</td><td><Tag tone={STATUS_TONE[o.payment_status]}>{STATUS_LABEL[o.payment_status]}</Tag></td>
                  <td className="num whitespace-nowrap text-muted">{when(o.created_at)}</td><td><button type="button" className="btn btn-sm btn-line" onClick={() => setOpen(o)}>Open</button></td>
                </tr>
              ))}
            </Table>
          </>
        );
      }}</Loadable>
      {open && <OrderSheet order={open} onClose={() => setOpen(null)} onChanged={() => { orders.refresh(); setOpen(null); }} />}
    </>
  );
}

function OrderSheet({ order, onClose, onChanged }: { order: AdminOrder; onClose: () => void; onChanged: () => void }) {
  const { call, run } = useAdmin();
  const rows: Array<[string, string | null | undefined]> = [
    ['Item', itemOf(order)], ['Customer', `${order.customer_name}, ${order.customer_email}`], ['Total', `${money(order.total_usd)} ${order.currency}`], ['Discount', order.discount_usd ? `${money(order.discount_usd)} ${order.discount_code || ''}` : null],
    ['Refunded', order.refunded_usd ? money(order.refunded_usd) : null], ['Created', when(order.created_at)], ['Paid', when(order.paid_at)], ['PayPal order', order.paypal_order_id], ['PayPal transaction', order.paypal_capture_id], ['Customer entered', order.customer_reported_tx], ['Receipt', order.receipt_number],
  ];
  return (
    <Sheet open onClose={onClose} title={`Order ${order.order_number}`} wide>
      <Tag tone={STATUS_TONE[order.payment_status]}>{STATUS_LABEL[order.payment_status]}</Tag>
      {order.review_reason && (
        <div className="notice notice-bad mt-5"><p className="font-medium">Needs a check</p><p className="mt-1">{order.review_reason}</p>
          <div className="mt-3"><Confirm label="Mark as handled" question="Did you sort this out in PayPal or with the customer?" action="Handled" danger={false} onConfirm={() => run(() => call(`/orders/${order.order_number}/resolve-review`, { body: { note: '' } }), 'Marked as handled.').then((ok) => ok && onChanged())} /></div></div>
      )}
      <dl className="mt-5 border-t border-line">{rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex justify-between gap-6 border-b border-line py-2.5"><dt className="text-muted">{k}</dt><dd className="text-right break-all">{v}</dd></div>)}</dl>
      {order.payment_status === 'pending' && (
        <>
          <Section title="Confirm the payment by hand" note="Only for payments you can see in your PayPal account. The files unlock and the customer gets an email."><ConfirmPayment order={order} onDone={onChanged} /></Section>
          <Section title="Cancel the order"><Confirm label="Cancel order" question="Cancel this unpaid order?" action="Cancel it" onConfirm={() => run(() => call(`/orders/${order.order_number}/cancel`, { method: 'POST' }), 'Order cancelled.').then((ok) => ok && onChanged())} /></Section>
        </>
      )}
      {(order.payment_status === 'paid' || order.payment_status === 'partially_refunded') && (
        <Section title="Record a refund" note="First refund the customer in PayPal. This only writes it down here. With automatic confirmation the store does this by itself."><RecordRefund order={order} onDone={onChanged} /></Section>
      )}
    </Sheet>
  );
}

function RecordRefund({ order, onDone }: { order: { order_number: string; total_usd: number; refunded_usd?: number }; onDone: () => void }) {
  const { call, run } = useAdmin();
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      if (await run(() => call(`/orders/${order.order_number}/record-refund`, { body: { refundedUsd: Number(amount) } }), 'Refund recorded. The customer has been told.')) onDone();
      setBusy(false);
    }}>
      <Field label="Total refunded so far, USD" hint={`The full ${money(order.total_usd)} closes the downloads. A smaller amount keeps them open.`}><input className="input num" required type="number" step="0.01" min="0.01" max={order.total_usd} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <button className="btn btn-line justify-self-start" disabled={busy}>Record refund</button>
    </form>
  );
}

function ConfirmPayment({ order, onDone }: { order: { order_number: string; total_usd: number; customer_reported_tx?: string | null }; onDone: () => void }) {
  const { call, run } = useAdmin();
  const [tx, setTx] = useState(order.customer_reported_tx || '');
  const [amount, setAmount] = useState('');
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      if (await run(() => call(`/orders/${order.order_number}/confirm-payment`, { body: { transactionId: tx, amountUsd: Number(amount), confirmed: seen } }), 'Saved. The customer has been told.')) onDone();
      setBusy(false);
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="PayPal transaction ID"><input className="input num uppercase" required value={tx} onChange={(e) => setTx(e.target.value)} autoComplete="off" /></Field>
        <Field label="Amount received, USD" hint={`The order total is ${money(order.total_usd)}.`}><input className="input num" required type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      </div>
      <label className="flex gap-3"><input type="checkbox" required className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={seen} onChange={(e) => setSeen(e.target.checked)} />I found this payment in my PayPal account and its status is Completed.</label>
      <button className="btn btn-primary justify-self-start" disabled={busy}>Confirm payment</button>
    </form>
  );
}

export function Customers() {
  const { call, download } = useAdmin();
  const list = useAsync(() => call<{ customers: Array<{ customer_email: string; customer_name: string; total_orders: number; paid_orders: number; total_spent_usd: number; last_activity: string }> }>('/customers'), []);
  return (
    <>
      <PageHead title="Customers"><button type="button" className="btn btn-line" onClick={() => download('/export/customers.csv', 'customers.csv')}><Download size={18} /> Export CSV</button></PageHead>
      <Loadable state={list}>{({ customers }) => (
        <Table head={['Customer', 'Email', 'Paid orders', 'Spent', 'Last order']} count={customers.length} empty="No customers yet.">
          {customers.map((c) => <tr key={c.customer_email}><td className="font-medium">{c.customer_name}</td><td><a className="link" href={`mailto:${c.customer_email}`}>{c.customer_email}</a></td><td className="num">{c.paid_orders} of {c.total_orders}</td><td className="num">{money(c.total_spent_usd)}</td><td className="num whitespace-nowrap text-muted">{when(c.last_activity)}</td></tr>)}
        </Table>
      )}</Loadable>
    </>
  );
}

interface Discount { id: string; code: string; kind: 'percent' | 'fixed'; amount: number; applies_to: string; min_subtotal_usd: number; max_uses: number | null; used_count: number; expires_at: string | null; active: number }
const TARGETS: Record<string, string> = { all: 'Everything', basic_lease: 'Basic Lease', exclusive_lease: 'Exclusive Lease', mix_master: 'Mix & Master', custom_beat: 'Custom beat' };

export function Discounts() {
  const { call, run } = useAdmin();
  const list = useAsync(() => call<{ available: boolean; discounts: Discount[] }>('/discounts'), []);
  const blank = { code: '', kind: 'percent', amount: '', applies_to: 'all', min_subtotal_usd: '', max_uses: '', expires_at: '' };
  const [f, setF] = useState(blank);
  const [editing, setEditing] = useState<Discount | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const reset = () => { setF(blank); setEditing(null); };
  const edit = (d: Discount) => {
    setEditing(d);
    setF({ code: d.code, kind: d.kind, amount: String(d.amount), applies_to: d.applies_to, min_subtotal_usd: d.min_subtotal_usd ? String(d.min_subtotal_usd) : '', max_uses: d.max_uses ? String(d.max_uses) : '', expires_at: toLocalInput(d.expires_at) });
    form.current?.scrollIntoView({ block: 'center' });
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const { code, ...rest } = f;
    const body = { ...rest, amount: Number(f.amount), min_subtotal_usd: Number(f.min_subtotal_usd) || 0, max_uses: f.max_uses ? Number(f.max_uses) : null, expires_at: fromLocalInput(f.expires_at) || null };
    const ok = await run(() => (editing ? call(`/discounts/${editing.id}`, { method: 'PATCH', body }) : call('/discounts', { body: { ...body, code } })), editing ? 'Code saved.' : 'Code created.');
    if (ok) { reset(); list.refresh(); }
  };
  return (
    <>
      <PageHead title="Promo codes" />
      <Loadable state={list}>{({ available, discounts }) => (
        <>
          {!available && <p className="notice mb-8">Customers cannot use codes yet. PayPal Hosted Buttons always charge a fixed price, so a discount needs the PayPal Orders API. Add PAYPAL_CLIENT_SECRET and PAYPAL_CLIENT_ID on the server to turn it on.</p>}
          <form ref={form} onSubmit={save} className="card p-5 sm:p-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4 items-end mb-10">
            <h2 className="title sm:col-span-2 lg:col-span-4">{editing ? `Edit ${editing.code}` : 'New code'}</h2>
            <Field label="Code"><input className="input num uppercase" required disabled={Boolean(editing)} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
            <Field label="Type"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="percent">Percent</option><option value="fixed">USD off</option></select></Field>
            <Field label="Amount"><input className="input num" required type="number" step="0.01" min="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
            <Field label="Works for"><select className="input" value={f.applies_to} onChange={(e) => setF({ ...f, applies_to: e.target.value })}>{Object.entries(TARGETS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Minimum subtotal, USD"><input className="input num" type="number" step="0.01" min="0" placeholder="None" value={f.min_subtotal_usd} onChange={(e) => setF({ ...f, min_subtotal_usd: e.target.value })} /></Field>
            <Field label="Max uses"><input className="input num" type="number" min="1" placeholder="No limit" value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: e.target.value })} /></Field>
            <Field label="Ends"><input className="input num" type="datetime-local" value={f.expires_at} onChange={(e) => setF({ ...f, expires_at: e.target.value })} /></Field>
            <div className="flex gap-2.5"><button className="btn btn-primary flex-1">{editing ? 'Save' : 'Create'}</button>{editing && <button type="button" className="btn btn-line" onClick={reset}>Cancel</button>}</div>
          </form>
          <Table head={['Code', 'Discount', 'Works for', 'From', 'Used', 'Ends', 'State', '']} count={discounts.length} empty="No codes yet.">
            {discounts.map((d) => (
              <tr key={d.id}><td className="font-semibold">{d.code}</td><td className="num">{d.kind === 'percent' ? `${d.amount}%` : money(d.amount)}</td><td>{TARGETS[d.applies_to]}</td><td className="num">{d.min_subtotal_usd ? money(d.min_subtotal_usd) : ''}</td><td className="num">{d.used_count}{d.max_uses ? ` of ${d.max_uses}` : ''}</td><td className="num">{when(d.expires_at) || 'Never'}</td><td><Tag tone={d.active ? 'good' : 'wait'}>{d.active ? 'On' : 'Off'}</Tag></td>
                <td><div className="flex gap-2 justify-end"><button type="button" className="btn btn-sm btn-line" onClick={() => edit(d)}>Edit</button><button type="button" className="btn btn-sm btn-line" onClick={() => run(() => call(`/discounts/${d.id}`, { method: 'PATCH', body: { active: !d.active } })).then(list.refresh)}>{d.active ? 'Turn off' : 'Turn on'}</button>{!d.used_count && <Confirm label="Delete" question="Delete this code?" action="Delete" onConfirm={() => run(() => call(`/discounts/${d.id}`, { method: 'DELETE' }), 'Code deleted.').then(list.refresh)} />}</div></td></tr>
            ))}
          </Table>
        </>
      )}</Loadable>
    </>
  );
}

interface PaymentsData {
  transactions: Array<Record<string, string | number>>; webhooks: Array<Record<string, string | number>>; auditLogs: Array<Record<string, string>>;
  diagnostics: { paypalClientId: string; paypalMode: string; ordersApiEnabled: boolean; webhookIdConfigured: boolean };
}
interface Attention { reported: Array<{ order_number: string; customer_name: string; customer_email: string; total_usd: number; customer_reported_tx: string; customer_reported_at: string }>; review: Array<{ order_number: string; customer_name: string; total_usd: number; review_reason: string; updated_at: string }> }

export function Payments() {
  const { call, download } = useAdmin();
  const data = useAsync(() => call<PaymentsData>('/payments'), []);
  const insight = useAsync(() => call<{ attention: Attention }>('/insights?range=7d'), []);
  const refresh = () => { data.refresh(); insight.refresh(); };
  return (
    <>
      <PageHead title="Payments"><button type="button" className="btn btn-line" onClick={() => download('/export/transactions.csv', 'transactions.csv')}><Download size={18} /> Export CSV</button></PageHead>
      <Loadable state={insight}>{({ attention: a }) => (
        <>
          {a.reported.length > 0 && <Section title="Customers waiting for you" note="They paid with a PayPal Hosted Button and sent their transaction ID. Find it in PayPal under Activity, compare the amount, then confirm.">
            <ul className="border-t border-line">{a.reported.map((o) => <li key={o.order_number} className="border-b border-line py-6"><p className="font-semibold num mb-4">{o.order_number}, {o.customer_name}, {money(o.total_usd)} <span className="font-normal text-muted">sent {when(o.customer_reported_at)}</span></p><ConfirmPayment order={o} onDone={refresh} /></li>)}</ul></Section>}
          {a.review.length > 0 && <Section title="Payments to check"><Table head={['Order', 'Customer', 'Amount', 'Reason']} count={a.review.length} empty="">{a.review.map((o) => <tr key={o.order_number}><td className="num font-medium">{o.order_number}</td><td>{o.customer_name}</td><td className="num">{money(o.total_usd)}</td><td>{o.review_reason}</td></tr>)}</Table><p className="mt-3 text-muted">Open the order under Orders to mark it as handled.</p></Section>}
        </>
      )}</Loadable>
      <Loadable state={data}>{(d) => (
        <>
          <Section title="Connection">
            <dl className="border-t border-line max-w-[720px]">
              {([['PayPal mode', d.diagnostics.paypalMode === 'live' ? 'Live' : 'Sandbox (no real money)'], ['How customers pay', d.diagnostics.ordersApiEnabled ? 'Orders API, confirmed automatically' : 'Hosted Buttons, you confirm each payment'], ['PayPal messages (webhook)', d.diagnostics.webhookIdConfigured ? 'Set up' : 'Not set up'], ['Client ID', d.diagnostics.paypalClientId]] as const).map(([k, v]) => <div key={k} className="grid sm:grid-cols-[14rem_1fr] gap-x-4 border-b border-line py-2.5"><dt className="text-muted">{k}</dt><dd className="break-all">{v}</dd></div>)}
            </dl>
          </Section>
          <Section title="Transactions"><Table head={['Date', 'Order', 'Event', 'Amount', 'Status', 'PayPal ID']} count={d.transactions.length} empty="No transactions yet.">{d.transactions.map((t) => <tr key={t.id}><td className="num whitespace-nowrap text-muted">{when(String(t.created_at))}</td><td className="num">{t.order_number}</td><td>{String(t.event_type)}</td><td className="num">{money(Number(t.amount_usd || 0))}</td><td>{t.status}</td><td className="num text-sm">{t.transaction_id}</td></tr>)}</Table></Section>
          <Section title="Messages from PayPal"><Table head={['Date', 'Event', 'Genuine', 'Result']} count={d.webhooks.length} empty="PayPal has not sent any messages yet.">{d.webhooks.map((w) => <tr key={w.id}><td className="num whitespace-nowrap text-muted">{when(String(w.created_at))}</td><td>{w.event_type}</td><td>{w.verified ? 'Yes' : 'No, ignored'}</td><td>{w.status}</td></tr>)}</Table></Section>
          <Section title="Studio activity"><Table head={['Date', 'Action', 'On']} count={d.auditLogs.length} empty="">{d.auditLogs.slice(0, 40).map((l) => <tr key={l.id}><td className="num whitespace-nowrap text-muted">{when(l.created_at)}</td><td>{l.action.toLowerCase().replace(/_/g, ' ')}</td><td className="text-sm break-all">{l.entity_id}</td></tr>)}</Table></Section>
        </>
      )}</Loadable>
    </>
  );
}

export function Emails() {
  const { call, run } = useAdmin();
  const data = useAsync(() => call<{ logs: EmailDeliveryLog[]; config: { provider: string; from: string; adminEmail: string; supportEmail: string; hasLiveCredentials: boolean } }>('/emails'), []);
  const [open, setOpen] = useState<EmailDeliveryLog | null>(null);
  const label: Record<string, [string, string]> = { sent: ['Sent', 'good'], failed: ['Not delivered', 'bad'], retrying: ['Trying again', 'wait'], simulated: ['Saved only', 'wait'] };
  return (
    <>
      <PageHead title="Emails" note="Undelivered emails are tried again on their own. Customers always reach their files through the order page, even if an email never arrives." />
      <Loadable state={data}>{({ logs, config }) => (
        <>
          <p className={`notice mb-8 ${config.hasLiveCredentials ? '' : 'notice-bad'}`}>{config.hasLiveCredentials ? <>Sending through {config.provider} from {config.from}. New orders are reported to {config.adminEmail}.</> : 'No email service is connected, so emails are saved here but not sent. Add RESEND_API_KEY or BREVO_API_KEY on the server.'}</p>
          <Table head={['Date', 'To', 'Subject', 'State', '']} count={logs.length} empty="No emails yet.">
            {logs.map((l) => <tr key={l.id}><td className="num whitespace-nowrap text-muted">{when(l.created_at)}</td><td>{l.recipient_email}</td><td className="min-w-[240px]">{l.subject}{l.error_message && l.status !== 'sent' && <span className="block text-sm text-danger">{l.error_message}</span>}</td><td><Tag tone={label[l.status]?.[1]}>{label[l.status]?.[0] || l.status}</Tag></td>
              <td><div className="flex gap-2 justify-end"><button type="button" className="btn btn-sm btn-line" onClick={() => setOpen(l)}>Read</button><button type="button" className="btn btn-sm btn-line" onClick={() => run(async () => { const r = await call<{ status: string }>(`/emails/${l.id}/resend`, { method: 'POST' }); if (r.status === 'failed') throw new Error('It could not be delivered again.'); }, 'Sent again.').then(data.refresh)}>Send again</button></div></td></tr>)}
          </Table>
        </>
      )}</Loadable>
      {open && <Sheet open onClose={() => setOpen(null)} title={open.subject} wide><iframe title={open.subject} sandbox="" srcDoc={open.html_preview} className="w-full h-[70vh] bg-white" /></Sheet>}
    </>
  );
}

export function Projects() {
  const { call } = useAdmin();
  const data = useAsync(() => call<{ projects: Array<ServiceProject & { order_number: string; payment_status: string; total_usd: number }>; uploads: CustomerUpload[] }>('/service-projects'), []);
  const [done, setDone] = useState(false);
  return (
    <>
      <PageHead title="Service projects"><label className="flex items-center gap-2.5"><input type="checkbox" className="w-5 h-5 accent-[var(--accent)]" checked={done} onChange={(e) => setDone(e.target.checked)} />Show finished and unpaid</label></PageHead>
      <Loadable state={data}>{({ projects, uploads }) => {
        const shown = projects.filter((p) => done || !['Completed', 'Cancelled', 'Refunded', 'Awaiting Payment'].includes(p.status));
        return shown.length ? <ul className="border-t border-line">{shown.map((p) => <Project key={p.id + p.updated_at} p={p} uploads={uploads.filter((u) => u.service_project_id === p.id)} refresh={data.refresh} />)}</ul> : <p className="card px-5 py-9 text-muted">No open projects.</p>;
      }}</Loadable>
    </>
  );
}

function Project({ p, uploads, refresh }: { p: ServiceProject & { order_number: string; payment_status: string }; uploads: CustomerUpload[]; refresh: () => void }) {
  const { call, run, download } = useAdmin();
  const [status, setStatus] = useState<string>(p.status);
  const [notes, setNotes] = useState(p.admin_notes || '');
  const [notify, setNotify] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const brief: Array<[string, string]> = [['Song', p.song_title], ['Genre', p.preferred_genre], ['BPM', p.preferred_bpm], ['Key', p.preferred_key], ['Mood', p.mood], ['Direction', p.creative_direction], ['References', p.reference_tracks], ['Artists', p.artist_inspiration], ['Notes', p.additional_notes]];
  const deliver = async (file?: File) => {
    if (!file) return;
    const form = new FormData();
    form.append('deliverableFile', file);
    setProgress(0);
    await run(() => call(`/service-projects/${p.id}/deliverable`, { body: form, onProgress: setProgress }), 'Delivered. The customer has been told.');
    setProgress(null);
    refresh();
  };
  return (
    <li className="border-b border-line py-8 grid gap-8 lg:grid-cols-2">
      <div>
        <h2 className="text-lg font-semibold">{p.service_slug === 'mix_master' ? 'Mix & Master' : 'Custom beat'} for {p.artist_name}</h2>
        <p className="num text-muted">{p.order_number}, {p.email}, {when(p.created_at)}</p>
        <p className="mt-2"><Tag tone={STATUS_TONE[p.payment_status]}>{STATUS_LABEL[p.payment_status]}</Tag></p>
        <dl className="mt-4 grid gap-2">{brief.filter(([, v]) => v).map(([k, v]) => <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-3"><dt className="text-muted">{k}</dt><dd className="whitespace-pre-wrap break-words">{v}</dd></div>)}</dl>
        <h3 className="mt-5 font-medium">Files</h3>
        {uploads.length ? <ul className="mt-1">{uploads.map((u) => <li key={u.id}><button type="button" className="link py-1.5 text-left break-all" onClick={() => download(`/service-uploads/${u.id}/download`, u.original_filename)}>{u.original_filename}</button> <span className="num text-sm text-muted">{fileSize(u.size_bytes)}, {u.uploaded_by === 'admin' ? 'from you' : u.file_role.replace('_', ' ')}</span></li>)}</ul> : <p className="text-muted">The customer has not sent any files.</p>}
      </div>
      <form className="grid gap-4 content-start" onSubmit={(e) => { e.preventDefault(); void run(() => call(`/service-projects/${p.id}`, { method: 'PATCH', body: { status, admin_notes: notes, notifyCustomer: notify } }), 'Project saved.').then(refresh); }}>
        <Field label="Status"><select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>{SERVICE_ORDER_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Note to the customer" hint="Shown on the order page and in the status email."><textarea className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <label className="flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={notify} onChange={(e) => setNotify(e.target.checked)} />Email the customer when the status changes</label>
        <div className="flex flex-wrap gap-3"><button className="btn btn-primary">Save</button>
          <label className="btn btn-line focus-within:outline-2 focus-within:outline-accent">{progress === null ? 'Upload finished work' : `Uploading ${Math.round(progress * 100)}%`}<input type="file" className="visually-hidden" accept=".wav,.mp3,.zip,.pdf" disabled={progress !== null} onChange={(e) => { void deliver(e.target.files?.[0]); e.target.value = ''; }} /></label></div>
      </form>
    </li>
  );
}
