import { createContext, useCallback, useContext, useState } from 'react';
import { ApiError } from '../lib/api';
import { Loader } from 'lucide-react';

interface AdminContextValue {
  token: string;
  signOut: () => void;
  notify: (message: string, bad?: boolean) => void;
}
export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin() {
  const ctx = useContext(AdminContext)!;
  const { token, signOut, notify } = ctx;

  /** Sends JSON or a form. Uses XMLHttpRequest for forms, because fetch cannot report upload progress. */
  const call = useCallback(
    <T,>(url: string, options: { method?: string; body?: unknown; onProgress?: (ratio: number) => void } = {}): Promise<T> =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(options.method || (options.body === undefined ? 'GET' : 'POST'), `/api/admin${url}`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        if (options.onProgress) xhr.upload.onprogress = (e) => e.lengthComputable && options.onProgress!(e.loaded / e.total);
        xhr.onerror = () => reject(new ApiError('No connection to the server.', 0));
        xhr.onload = () => {
          let data: Record<string, unknown> = {};
          try {
            data = JSON.parse(xhr.responseText || '{}');
          } catch {
            /* not JSON: the status decides */
          }
          if (xhr.status === 401) signOut();
          if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
          else reject(new ApiError(String(data.error || `The server answered with an error (${xhr.status}).`), xhr.status, '', data));
        };
        if (options.body instanceof FormData) xhr.send(options.body);
        else {
          xhr.setRequestHeader('Content-Type', 'application/json');
          xhr.send(options.body === undefined ? null : JSON.stringify(options.body));
        }
      }),
    [token, signOut],
  );

  /** Downloads need the admin token, so a plain link would not work. */
  const download = useCallback(
    async (url: string, fallbackName: string) => {
      const res = await fetch(`/api/admin${url}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        notify(data.error || 'The download failed.', true);
        return;
      }
      const name = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
    },
    [token, notify],
  );

  /** Runs an action, says what happened, and never leaves an error silent. */
  const run = useCallback(
    async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
      try {
        await action();
        if (success) notify(success);
        return true;
      } catch (err) {
        notify((err as Error).message, true);
        return false;
      }
    },
    [notify],
  );
  return { call, download, run, notify };
}

export function PageHead({ title, note, children }: { title: string; note?: string; children?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 mb-8">
      <div><h1 className="title text-[1.75rem] leading-tight">{title}</h1>{note && <p className="mt-1.5 text-muted prose-measure">{note}</p>}</div>
      {children && <div className="flex flex-wrap items-center gap-2.5">{children}</div>}
    </header>
  );
}

export const Section = ({ title, note, children, action }: { title: string; note?: string; children: React.ReactNode; action?: React.ReactNode }) => (
  <section className="mt-10">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-3"><h2 className="title text-[1.0625rem]">{title}</h2>{action}</div>
    {note && <p className="-mt-1.5 mb-4 text-muted prose-measure">{note}</p>}
    {children}
  </section>
);

/** Headline numbers. The fourth value marks one that is live. */
export function Stats({ rows }: { rows: Array<[string, string, string?, boolean?]> }) {
  return (
    <dl className={`grid grid-cols-2 gap-3 ${rows.length > 4 ? 'md:grid-cols-3 xl:grid-cols-6' : 'lg:grid-cols-4'}`}>
      {rows.map(([label, value, note, live]) => (
        <div key={label} className="card p-4 lg:p-5">
          <dt className="text-sm text-muted flex items-center gap-2">{live && <i className="live-dot" />}{label}</dt>
          <dd className="mt-2"><span className="num block text-[1.5rem] leading-tight">{value}</span>{note && <span className="block text-sm text-muted mt-1">{note}</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<readonly [string, string]> }) {
  return (
    <div role="group" aria-label={label} className="flex border border-control rounded-theme p-1 gap-0.5">
      {options.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)} className="px-3 min-h-10 rounded-[calc(var(--radius)-3px)] text-[0.9375rem] text-muted transition-colors hover:text-ink aria-pressed:bg-accent aria-pressed:text-on-accent aria-pressed:font-medium">{text}</button>)}
    </div>
  );
}

export const placeName = (v: { city: string; country_name: string }) => [v.city, v.country_name].filter((x) => x && x !== 'Unknown').join(', ') || 'Unknown place';
export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  const say = (n: number, unit: string) => `${Math.floor(n)} ${unit}${Math.floor(n) === 1 ? '' : 's'} ago`;
  return s < 60 ? 'just now' : s < 3600 ? say(s / 60, 'minute') : s < 86_400 ? say(s / 3600, 'hour') : say(s / 86_400, 'day');
}

export function Table({ head, children, empty, count, className = '' }: { className?: string; head: string[]; children: React.ReactNode; empty: string; count: number }) {
  if (!count) return <p className="card px-5 py-9 text-muted">{empty}</p>;
  return (
    <div className={`relative overflow-x-auto border-y border-line ${className}`} tabIndex={0} role="region" aria-label={`Table: ${head.filter(Boolean).join(', ')}`}>
      <table className="w-full text-left text-[0.9375rem]">
        <thead><tr className="text-muted text-sm">{head.map((h, i) => <th key={i} scope="col" className="font-medium py-2.5 pr-5 whitespace-nowrap">{h || <span className="visually-hidden">Actions</span>}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line [&>tr]:transition-colors [&>tr:hover]:bg-surface [&_td]:py-3 [&_td]:pr-5 [&_td]:align-middle">{children}</tbody>
      </table>
    </div>
  );
}

const TONES: Record<string, string> = {
  good: 'border-accent/50 bg-accent/10 text-accent', wait: 'border-control text-muted', bad: 'border-danger/60 text-danger', accent: 'border-accent text-accent',
};
export const Tag = ({ tone = 'wait', children }: { tone?: keyof typeof TONES | string; children: React.ReactNode }) => (
  <span className={`inline-block whitespace-nowrap rounded-theme border px-2 py-0.5 text-sm ${TONES[tone] || TONES.wait}`}>{children}</span>
);

/** Asks inside the page before something that cannot be taken back. */
export function Confirm({ label, question, action, onConfirm, danger = true, className = 'btn btn-sm btn-line' }: { label: React.ReactNode; question: string; action: string; onConfirm: () => Promise<unknown> | void; danger?: boolean; className?: string }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking) return <button type="button" className={className} onClick={() => setAsking(true)}>{label}</button>;
  return (
    <span role="alertdialog" aria-label={question} className="inline-flex flex-wrap items-center gap-2">
      <span className="text-sm">{question}</span>
      <button type="button" autoFocus className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={async () => { setBusy(true); await onConfirm(); setBusy(false); setAsking(false); }}>{action}</button>
      <button type="button" className="btn btn-sm btn-line" onClick={() => setAsking(false)}>Keep</button>
    </span>
  );
}

export function Loadable<T>({ state, children }: { state: { data: T | null; error: Error | null; refresh: () => void }; children: (data: T) => React.ReactNode }) {
  if (state.data) return <>{children(state.data)}</>;
  if (state.error) return <div role="alert" className="notice notice-bad"><p>{state.error.message}</p><button type="button" className="btn btn-sm btn-line mt-3" onClick={state.refresh}>Try again</button></div>;
  return <p role="status" className="flex items-center gap-3 text-muted py-10"><Loader size={18} className="spin" /> Loading</p>;
}

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
/** ISO to the local value of <input type="datetime-local">. */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : '');
