import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, X } from 'lucide-react';
import { useAsync } from '../lib/useAsync';
import { Cover, Field, Sheet } from '../components/ui';
import { Confirm, fromLocalInput, Loadable, PageHead, Tag, toLocalInput, useAdmin, when } from './kit';
import type { AdminBeat } from './Beats';

interface Vault {
  id: string; token: string; title: string; recipient_name: string; message: string; allow_download: boolean; stream_source: 'preview' | 'master'; expires_at: string | null;
  has_password: boolean; status: 'active' | 'expired' | 'revoked'; tracks: Array<{ id: string; title: string; plays: number }>;
  stats: { opens: number; plays: number; downloads: number; listeners: number; last_activity: string | null };
}

export function Vaults() {
  const { call, run, notify } = useAdmin();
  const vaults = useAsync(() => call<{ vaults: Vault[] }>('/vaults'), []);
  const [editing, setEditing] = useState<Vault | 'new' | null>(null);
  const copy = async (v: Vault) => {
    const url = `${window.location.origin}/vault/${v.token}`;
    try { await navigator.clipboard.writeText(url); notify('Link copied.'); } catch { window.prompt('Copy this link', url); }
  };
  return (
    <>
      <PageHead title="Private vaults" note="A private room for one artist, manager or label. Only people with the link can open it, and search engines never see it."><button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>Create a vault</button></PageHead>
      <Loadable state={vaults}>{({ vaults: list }) => list.length === 0 ? <p className="border-y border-line py-10 text-muted">No vaults yet.</p> : (
        <ul className="border-t border-line">
          {list.map((v) => (
            <li key={v.id} className="border-b border-line py-6 grid gap-5 lg:grid-cols-[1fr_auto]">
              <div>
                <h2 className="text-lg font-semibold flex flex-wrap items-center gap-3">{v.title}<Tag tone={v.status === 'active' ? 'good' : 'bad'}>{v.status === 'active' ? 'Open' : v.status === 'expired' ? 'Expired' : 'Revoked'}</Tag></h2>
                <p className="mt-1 text-muted">{v.recipient_name ? `For ${v.recipient_name}. ` : ''}{v.expires_at ? `Until ${when(v.expires_at)}. ` : 'No end date. '}{v.has_password ? 'With password. ' : ''}{v.allow_download ? 'Downloads allowed.' : 'Listening only.'}</p>
                <p className="mt-3">{v.tracks.map((t) => `${t.title} (${t.plays})`).join(', ')}</p>
                <p className="num mt-1 text-sm text-muted">Opened {v.stats.opens} {v.stats.opens === 1 ? 'time' : 'times'} by {v.stats.listeners} {v.stats.listeners === 1 ? 'person' : 'people'}, {v.stats.plays} plays, {v.stats.downloads} downloads{v.stats.last_activity ? `, last on ${when(v.stats.last_activity)}` : ''}</p>
              </div>
              <div className="flex flex-wrap gap-2 lg:justify-end content-start">
                {v.status === 'active' && <button type="button" className="btn btn-sm btn-primary" onClick={() => copy(v)}><Copy size={16} /> Copy link</button>}
                <button type="button" className="btn btn-sm btn-line" onClick={() => setEditing(v)}>Edit</button>
                {v.status === 'revoked' ? <button type="button" className="btn btn-sm btn-line" onClick={() => run(() => call(`/vaults/${v.id}/revoke`, { body: { revoked: false } }), 'The link works again.').then(vaults.refresh)}>Reopen</button>
                  : <Confirm label="Revoke" question="Close the link now?" action="Revoke" onConfirm={() => run(() => call(`/vaults/${v.id}/revoke`, { body: { revoked: true } }), 'The link is closed.').then(vaults.refresh)} />}
                <Confirm label="Delete" question="Delete vault and its statistics?" action="Delete" onConfirm={() => run(() => call(`/vaults/${v.id}`, { method: 'DELETE' }), 'Vault deleted.').then(vaults.refresh)} />
              </div>
            </li>
          ))}
        </ul>
      )}</Loadable>
      {editing && <VaultForm vault={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={vaults.refresh} />}
    </>
  );
}

function VaultForm({ vault, onClose, onSaved }: { vault: Vault | null; onClose: () => void; onSaved: () => void }) {
  const { call, notify } = useAdmin();
  const beats = useAsync(() => call<{ beats: AdminBeat[] }>('/beats'), []);
  const [f, setF] = useState({ title: vault?.title || '', recipient_name: vault?.recipient_name || '', message: vault?.message || '', password: '', allow_download: vault?.allow_download || false, stream_source: vault?.stream_source || 'preview', expires_at: toLocalInput(vault?.expires_at) });
  const [ids, setIds] = useState<string[]>(vault?.tracks.map((t) => t.id) || []);
  const [removePassword, setRemovePassword] = useState(false);
  const [error, setError] = useState('');
  const move = (i: number, d: number) => { const n = [...ids]; [n[i], n[i + d]] = [n[i + d], n[i]]; setIds(n); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const { password, ...rest } = f;
    try {
      await call(vault ? `/vaults/${vault.id}` : '/vaults', { method: vault ? 'PATCH' : 'POST', body: { ...rest, expires_at: fromLocalInput(f.expires_at) || null, beat_ids: ids, ...(password ? { password } : removePassword ? { password: null } : {}) } });
      notify(vault ? 'Vault saved.' : 'Vault created. Copy its link from the list.');
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Sheet open onClose={onClose} title={vault ? 'Edit vault' : 'Create a vault'} wide>
      <form onSubmit={save} className="grid gap-5">
        {error && <p role="alert" className="notice notice-bad">{error}</p>}
        <Field label="Title" hint="The recipient sees it as the headline."><input className="input" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Recipient (optional)"><input className="input" maxLength={120} value={f.recipient_name} onChange={(e) => setF({ ...f, recipient_name: e.target.value })} /></Field>
        <Field label="Personal message (optional)"><textarea className="input" maxLength={2000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
        <fieldset>
          <legend className="field-label">Tracks</legend>
          <Loadable state={beats}>{({ beats: all }) => {
            const usable = all.filter((b) => !['deleted', 'sold_exclusively'].includes(b.status));
            return (
              <>
                {ids.length > 0 && <ol className="border-t border-line mb-3">{ids.map((id, i) => { const b = all.find((x) => x.id === id); return b && (
                  <li key={id} className="flex items-center gap-3 border-b border-line py-1.5"><Cover url={b.cover_url} sizes="40px" className="w-10" /><span className="flex-1 truncate">{b.title}</span>
                    <button type="button" className="icon-btn" disabled={!i} aria-label={`Move ${b.title} up`} onClick={() => move(i, -1)}><ArrowUp size={17} /></button>
                    <button type="button" className="icon-btn" disabled={i === ids.length - 1} aria-label={`Move ${b.title} down`} onClick={() => move(i, 1)}><ArrowDown size={17} /></button>
                    <button type="button" className="icon-btn" aria-label={`Remove ${b.title}`} onClick={() => setIds(ids.filter((x) => x !== id))}><X size={17} /></button></li>); })}</ol>}
                <select className="input" aria-label="Add a track" value="" onChange={(e) => e.target.value && setIds([...ids, e.target.value])}><option value="">Add a track</option>{usable.filter((b) => !ids.includes(b.id)).map((b) => { const silent = f.stream_source === 'preview' ? !b.has_preview : !b.has_mp3 && !b.has_wav; return <option key={b.id} value={b.id} disabled={silent}>{b.title}{silent ? ' (nothing to play yet)' : b.is_vault ? ' (vault only)' : b.status === 'draft' ? ' (draft)' : ''}</option>; })}</select>
              </>
            );
          }}</Loadable>
        </fieldset>
        <Field label="What plays" hint="Untagged masters can be recorded by whoever has the link."><select className="input" value={f.stream_source} onChange={(e) => setF({ ...f, stream_source: e.target.value as 'preview' })}><option value="preview">Tagged previews</option><option value="master">Untagged masters</option></select></Field>
        <Field label="Closes on (optional)"><input className="input num" type="datetime-local" value={f.expires_at} onChange={(e) => setF({ ...f, expires_at: e.target.value })} /></Field>
        <Field label={vault?.has_password ? 'New password (optional)' : 'Password (optional)'} hint="Send it separately from the link."><input className="input" type="text" autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        {vault?.has_password && <label className="flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={removePassword} onChange={(e) => setRemovePassword(e.target.checked)} />Remove the current password</label>}
        <label className="flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={f.allow_download} onChange={(e) => setF({ ...f, allow_download: e.target.checked })} /><span>Allow downloads<span className="block text-sm text-muted">Gives out the untagged WAV, or the MP3 if there is no WAV.</span></span></label>
        <button className="btn btn-primary justify-self-start" disabled={!ids.length}>{vault ? 'Save' : 'Create vault'}</button>
      </form>
    </Sheet>
  );
}
