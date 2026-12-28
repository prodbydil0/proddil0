import { useState } from 'react';
import { Download } from 'lucide-react';
import type { LicenseConfig, LicenseTerms, ServiceConfig } from '../types';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { fileSize, money } from '../lib/format';
import { Field, Sheet } from '../components/ui';
import { Loadable, PageHead, Section, Table, useAdmin, when } from './kit';

export function Prices() {
  const data = useAsync(() => api<{ licenses: LicenseConfig[]; services: ServiceConfig[]; site: { paypal_orders_api_enabled: boolean } }>('/api/config'), []);
  const [license, setLicense] = useState<LicenseConfig | null>(null);
  const [service, setService] = useState<ServiceConfig | null>(null);
  return (
    <>
      <PageHead title="Licenses and prices" note="Changes count for new orders only. Every buyer keeps the exact terms and price they agreed to." />
      <Loadable state={data}>{({ licenses, services, site }) => (
        <>
          {!site.paypal_orders_api_enabled && <p className="notice mb-8">You use PayPal Hosted Buttons, and the price is stored inside each button at PayPal. If you change a price here, the store blocks that item until the PayPal Orders API is connected, so nobody is charged a wrong amount.</p>}
          <Section title="Beat licenses"><Table head={['License', 'Price', 'Terms version', 'PayPal button', '']} count={licenses.length} empty="">{licenses.map((l) => <tr key={l.slug}><td className="font-medium">{l.name}</td><td className="num">{money(l.price_usd)}</td><td className="num">{l.current_version}</td><td className="num text-muted">{l.paypal_hosted_button_id}</td><td className="text-right"><button type="button" className="btn btn-sm btn-line" onClick={() => setLicense(l)}>Edit</button></td></tr>)}</Table></Section>
          <Section title="Services"><Table head={['Service', 'Price', 'PayPal button', '']} count={services.length} empty="">{services.map((s) => <tr key={s.slug}><td className="font-medium">{s.name}</td><td className="num">{money(s.price_usd)}</td><td className="num text-muted">{s.paypal_hosted_button_id}</td><td className="text-right"><button type="button" className="btn btn-sm btn-line" onClick={() => setService(s)}>Edit</button></td></tr>)}</Table></Section>
        </>
      )}</Loadable>
      {license && <LicenseForm license={license} onClose={() => setLicense(null)} onSaved={data.refresh} />}
      {service && <ServiceForm service={service} onClose={() => setService(null)} onSaved={data.refresh} />}
    </>
  );
}

function LicenseForm({ license, onClose, onSaved }: { license: LicenseConfig; onClose: () => void; onSaved: () => void }) {
  const { call, run } = useAdmin();
  const [price, setPrice] = useState(String(license.price_usd));
  const [description, setDescription] = useState(license.description);
  const [terms, setTerms] = useState<LicenseTerms>(license.terms);
  return (
    <Sheet open onClose={onClose} title={`Edit ${license.name}`} wide>
      <form className="grid gap-5" onSubmit={async (e) => { e.preventDefault(); if (await run(() => call(`/licenses/${license.slug}`, { method: 'PATCH', body: { price_usd: Number(price), description, terms } }), `${license.name} is saved as a new version.`)) { onSaved(); onClose(); } }}>
        <p className="notice">These texts go into the signed PDF agreement. Have a lawyer check changes to rights, limits or publishing.</p>
        <Field label="Price, USD"><input className="input num" type="number" step="0.01" min="1" required value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
        <Field label="Description"><textarea className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        {(Object.keys(terms) as Array<keyof LicenseTerms>).map((k) => <Field key={k} label={k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}><textarea className="input min-h-[76px]" value={terms[k] || ''} onChange={(e) => setTerms({ ...terms, [k]: e.target.value })} /></Field>)}
        <button className="btn btn-primary justify-self-start">Save new version</button>
      </form>
    </Sheet>
  );
}

const SERVICE_FIELDS = [['description', 'Description'], ['turnaround_text', 'Turnaround'], ['revisions_text', 'Revisions'], ['supported_formats_text', 'Files to send'], ['delivery_conditions_text', 'Delivery'], ['exclusivity_text', 'Ownership'], ['publishing_terms_text', 'Publishing']] as const;
function ServiceForm({ service, onClose, onSaved }: { service: ServiceConfig; onClose: () => void; onSaved: () => void }) {
  const { call, run } = useAdmin();
  const [f, setF] = useState(service);
  return (
    <Sheet open onClose={onClose} title={`Edit ${service.name}`} wide>
      <form className="grid gap-5" onSubmit={async (e) => { e.preventDefault(); const body = Object.fromEntries(SERVICE_FIELDS.map(([k]) => [k, f[k]])); if (await run(() => call(`/services/${service.slug}`, { method: 'PATCH', body: { ...body, price_usd: Number(f.price_usd) } }), `${service.name} is saved.`)) { onSaved(); onClose(); } }}>
        <Field label="Price, USD"><input className="input num" type="number" step="0.01" min="1" required value={f.price_usd} onChange={(e) => setF({ ...f, price_usd: e.target.value as unknown as number })} /></Field>
        {SERVICE_FIELDS.map(([k, label]) => <Field key={k} label={label}><textarea className="input min-h-[76px]" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}
        <button className="btn btn-primary justify-self-start">Save</button>
      </form>
    </Sheet>
  );
}

const SETTINGS = [
  ['support_email', 'Support email', 'Shown to customers in the store, on orders and in emails.', 'email'],
  ['admin_notification_email', 'Your email', 'New orders and projects are reported here.', 'email'],
  ['email_from', 'Sender', 'For example: prod.dil0 <orders@yourdomain.com>. The domain must be verified with your email service.', 'text'],
] as const;
export function Settings() {
  const { call, run } = useAdmin();
  const data = useAsync(() => call<{ settings: Record<string, string> }>('/settings'), []);
  return (
    <>
      <PageHead title="Settings" note="Keys and passwords are not here on purpose. They live in the .env file on the server." />
      <Loadable state={data}>{({ settings }) => (
        <form key={JSON.stringify(settings)} className="grid gap-5 max-w-[560px]" onSubmit={(e) => { e.preventDefault(); void run(() => call('/settings', { method: 'PATCH', body: Object.fromEntries(new FormData(e.currentTarget)) }), 'Settings saved.').then(data.refresh); }}>
          {SETTINGS.map(([k, label, hint, type]) => <Field key={k} label={label} hint={hint}><input className="input" type={type} name={k} defaultValue={settings[k] || ''} /></Field>)}
          <Field label="Email service"><select className="input" name="email_provider" defaultValue={settings.email_provider || 'resend'}><option value="resend">Resend</option><option value="brevo">Brevo</option></select></Field>
          <button className="btn btn-primary justify-self-start">Save settings</button>
        </form>
      )}</Loadable>
    </>
  );
}

export function Backups() {
  const { call, run, download, notify } = useAdmin();
  const data = useAsync(() => call<{ backups: Array<{ name: string; size_bytes: number; created_at: string }> }>('/backups'), []);
  const [restore, setRestore] = useState<string | null>(null);
  const [text, setText] = useState('');
  return (
    <>
      <PageHead title="Backup and export" note="A backup holds the whole database: beats, orders, customers, licenses and settings. Audio and artwork files are not inside, so copy the storage folder as well.">
        <button type="button" className="btn btn-primary" onClick={() => run(() => call('/backup', { method: 'POST' }), 'Backup created.').then(data.refresh)}>Back up now</button>
      </PageHead>
      <Loadable state={data}>{({ backups }) => (
        <Table head={['Backup', 'Created', 'Size', '']} count={backups.length} empty="No backups yet.">
          {backups.map((b) => <tr key={b.name}><td className="num break-all">{b.name}</td><td className="num whitespace-nowrap text-muted">{when(b.created_at)}</td><td className="num whitespace-nowrap">{fileSize(b.size_bytes)}</td><td><div className="flex justify-end gap-2"><button type="button" className="btn btn-sm btn-line" onClick={() => download(`/backups/${b.name}`, b.name)}><Download size={16} /> Download</button><button type="button" className="btn btn-sm btn-line" onClick={() => { setText(''); setRestore(b.name); }}>Restore</button></div></td></tr>)}
        </Table>
      )}</Loadable>
      <Section title="Export as CSV" note="Opens in Excel, Numbers or Google Sheets."><div className="flex flex-wrap gap-2.5">{['orders', 'customers', 'transactions', 'beats'].map((t) => <button key={t} type="button" className="btn btn-line capitalize" onClick={() => download(`/export/${t}.csv`, `${t}.csv`)}>{t}</button>)}</div></Section>
      {restore && (
        <Sheet open onClose={() => setRestore(null)} title="Restore a backup">
          <form className="grid gap-5" onSubmit={async (e) => { e.preventDefault(); if (await run(async () => { const r = await call<{ safetyBackup: string }>(`/backups/${restore}/restore`, { body: { confirm: text } }); notify(`Restored. The state from before is saved as ${r.safetyBackup}.`); })) { setRestore(null); data.refresh(); } }}>
            <p>The store goes back to <strong className="break-all">{restore}</strong>. Orders and changes made after it disappear from the database. The current state is saved as a new backup first.</p>
            <Field label="Type RESTORE to confirm"><input className="input" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" /></Field>
            <button className="btn btn-danger" disabled={text !== 'RESTORE'}>Restore this backup</button>
          </form>
        </Sheet>
      )}
    </>
  );
}
