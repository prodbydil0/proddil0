import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Star, Upload, X } from 'lucide-react';
import type { Beat } from '../types';
import { useAsync } from '../lib/useAsync';
import { clock, fileSize } from '../lib/format';
import { Cover, Field, Sheet } from '../components/ui';
import { Confirm, fromLocalInput, Loadable, PageHead, Section, Table, Tag, toLocalInput, useAdmin, when } from './kit';

export type AdminBeat = Beat & { has_preview: boolean };
const SLOTS = [
  ['coverFile', 'Cover artwork', '.jpg,.jpeg,.png,.webp', 'Square, 1200 px or larger'],
  ['previewFile', 'Tagged preview', '.mp3,.wav', 'Public. With your tag on it'],
  ['mp3File', 'Untagged MP3', '.mp3', 'Private until paid'],
  ['wavFile', 'Untagged WAV', '.wav', 'Private until paid'],
  ['zipFile', 'Stems ZIP', '.zip', 'Private until paid'],
] as const;
type Slot = (typeof SLOTS)[number][0];
type Files = Partial<Record<Slot, File>>;

/** Decides what a dropped file is from its ending and its name. */
function slotFor(file: File): Slot | null {
  const name = file.name.toLowerCase();
  if (/\.(jpe?g|png|webp)$/.test(name)) return 'coverFile';
  if (name.endsWith('.zip')) return 'zipFile';
  const tagged = /(tag|preview|snippet|demo)/.test(name) && !/untag/.test(name);
  if (/\.(mp3|wav)$/.test(name)) return tagged ? 'previewFile' : name.endsWith('.wav') ? 'wavFile' : 'mp3File';
  return null;
}
const NOTE = /(^|[\s_\-(])([a-g])\s?(#|sharp|b|flat)?\s?(maj(?:or)?|min(?:or)?|m)(?=$|[\s_\-).])/i;

/** Reads "Night Shift_142bpm_F#min_tagged.mp3" into its parts. */
export function parseName(filename: string): { title: string; bpm?: number; key?: string } {
  let base = filename.replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ');
  const bpm = /(\d{2,3})\s?bpm/i.exec(base) || /(?:^|\s|-)((?:[6-9]\d|1\d\d|2[0-4]\d))(?=\s|-|$)/.exec(base);
  if (bpm) base = base.replace(bpm[0], ' ');
  const key = NOTE.exec(base);
  if (key) base = base.replace(key[0], ' ');
  const title = base.replace(/\b(un)?tagged\b|\b(stems?|trackouts?|cover|artwork|preview|master|final|wav|mp3|prod\.?\s?dil0)\b/gi, ' ').replace(/[\s-]+/g, ' ').trim();
  return {
    title,
    bpm: bpm ? Number(bpm[1]) : undefined,
    key: key ? `${key[2].toUpperCase()}${key[3] ? (/#|sharp/i.test(key[3]) ? '#' : 'b') : ''} ${/^maj/i.test(key[4]) ? 'Major' : 'Minor'}` : undefined,
  };
}

const VIEWS = { store: 'In the store', draft: 'Drafts', sold: 'Sold', removed: 'Removed' } as const;
const viewOf = (b: AdminBeat): keyof typeof VIEWS => (b.status === 'published' ? 'store' : b.status === 'draft' ? 'draft' : b.status === 'sold_exclusively' ? 'sold' : 'removed');

export function Beats() {
  const { call, run } = useAdmin();
  const beats = useAsync(() => call<{ beats: AdminBeat[] }>('/beats'), []);
  const [view, setView] = useState<keyof typeof VIEWS>('store');
  const [editing, setEditing] = useState<AdminBeat | 'new' | null>(null);
  const [batch, setBatch] = useState(false);
  const [q, setQ] = useState('');
  const act = (b: AdminBeat, action: string, message: string) => run(() => call(`/beats/${b.id}/status`, { body: { action } }), message).then(beats.refresh);

  return (
    <>
      <PageHead title="Beats">
        <button type="button" className="btn btn-line" onClick={() => setBatch(true)}><Upload size={18} /> Upload several</button>
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>Add a beat</button>
      </PageHead>
      <Loadable state={beats}>{({ beats: all }) => {
        const shown = all.filter((b) => viewOf(b) === view && `${b.title} ${b.genre} ${b.musical_key}`.toLowerCase().includes(q.toLowerCase()));
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
              <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
                {Object.entries(VIEWS).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id as keyof typeof VIEWS)} className="px-3 min-h-10 rounded-theme text-muted hover:text-ink aria-pressed:bg-raised aria-pressed:text-ink">{label} <span className="num">{all.filter((b) => viewOf(b) === id).length}</span></button>
                ))}
              </div>
              <input type="search" className="input sm:max-w-[260px]" placeholder="Find a beat" aria-label="Find a beat" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <Table className="max-md:[&_tr>*:nth-child(2)]:hidden max-md:[&_tr>*:nth-child(3)]:hidden max-md:[&_tr>*:nth-child(4)]:hidden" head={['Beat', 'BPM and key', 'Files', 'Plays', view === 'sold' ? 'Sold' : 'State', '']} count={shown.length} empty={{ store: 'No beats in the store.', draft: 'No drafts.', sold: 'No beat has been sold exclusively.', removed: 'Nothing was removed.' }[view]}>
              {shown.map((b) => (
                <tr key={b.id}>
                  <td className="min-w-[240px]"><div className="flex items-center gap-3.5"><Cover url={b.cover_url} sizes="48px" className="w-12" /><div className="min-w-0"><button type="button" className="font-semibold hover:text-accent text-left" onClick={() => setEditing(b)}>{b.title}</button><p className="text-sm text-muted">{b.genre}{b.duration_sec ? `, ${clock(b.duration_sec)}` : ''}</p></div>{b.featured && <Star size={16} className="text-accent flex-none" fill="currentColor" aria-label="Featured on the home page" />}</div></td>
                  <td className="num whitespace-nowrap">{b.bpm}, {b.musical_key}</td>
                  <td><FileState beat={b} /></td>
                  <td className="num">{b.play_count}</td>
                  <td className="whitespace-nowrap">
                    {view === 'sold' ? <span className="num">{when(b.exclusive_sold_at)}</span> : b.is_vault ? <Tag>Vault only</Tag> : b.release_at && b.release_at > new Date().toISOString() ? <Tag tone="accent">Releases {when(b.release_at)}</Tag> : view === 'store' ? <Tag tone={b.has_mp3 && b.has_wav && b.has_zip ? 'good' : 'bad'}>{b.has_mp3 && b.has_wav && b.has_zip ? 'On sale' : 'Not for sale'}</Tag> : <Tag>{b.status === 'deleted' ? 'Deleted' : b.status === 'archived' ? 'Archived' : 'Draft'}</Tag>}
                  </td>
                  <td>
                    <div className="flex md:flex-wrap justify-end gap-2">
                      <button type="button" className="btn btn-sm btn-line" onClick={() => setEditing(b)}>Edit</button>
                      {view === 'store' && <button type="button" className="btn btn-sm btn-line" onClick={() => act(b, 'unpublish', `${b.title} is hidden from the store.`)}>Hide</button>}
                      {view === 'draft' && <button type="button" className="btn btn-sm btn-line" onClick={() => act(b, 'publish', `${b.title} is in the store.`)}>Publish</button>}
                      {view === 'removed' && <><button type="button" className="btn btn-sm btn-line" onClick={() => act(b, 'restore', `${b.title} is back in the store.`)}>Restore</button><DeleteForever beat={b} done={beats.refresh} /></>}
                      {(view === 'store' || view === 'draft') && <Confirm label="Remove" question="Move to Removed?" action="Remove" onConfirm={() => run(() => call(`/beats/${b.id}`, { method: 'DELETE' }), 'Moved to Removed. You can restore it there.').then(beats.refresh)} />}
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          </>
        );
      }}</Loadable>
      {editing && <Editor beat={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={beats.refresh} />}
      {batch && <Batch onClose={() => setBatch(false)} onSaved={() => { setView('draft'); beats.refresh(); }} />}
    </>
  );
}

function FileState({ beat }: { beat: AdminBeat }) {
  const list: Array<[string, boolean]> = [['Preview', beat.has_preview], ['MP3', beat.has_mp3], ['WAV', beat.has_wav], ['ZIP', beat.has_zip]];
  return <span className="flex gap-2.5 text-sm">{list.map(([n, ok]) => <span key={n} className={ok ? '' : 'text-danger line-through'}>{n}<span className="visually-hidden">{ok ? ' uploaded' : ' missing'}</span></span>)}</span>;
}

function DeleteForever({ beat, done }: { beat: AdminBeat; done: () => void }) {
  const { call, run } = useAdmin();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  return (
    <>
      <button type="button" className="btn btn-sm btn-line" onClick={() => setOpen(true)}>Delete</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Delete for good">
        <form className="grid gap-5" onSubmit={async (e) => { e.preventDefault(); if (await run(() => call(`/beats/${beat.id}?permanent=true`, { method: 'DELETE', body: { confirmTitle: text } }), 'Deleted.')) { setOpen(false); done(); } }}>
          <p>The beat “{beat.title}” leaves the database and cannot come back. Beats that were ever ordered are always kept.</p>
          <Field label={`Type ${beat.title} to confirm`}><input className="input" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" /></Field>
          <button className="btn btn-danger" disabled={text.trim() !== beat.title.trim()}>Delete for good</button>
        </form>
      </Sheet>
    </>
  );
}

function DropZone({ onFiles, children, multiple = true, accept }: { onFiles: (f: File[]) => void; children: React.ReactNode; multiple?: boolean; accept?: string }) {
  const [over, setOver] = useState(false);
  return (
    <label onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(Array.from(e.dataTransfer.files)); }}
      className={`flex items-center gap-4 px-5 py-6 border border-dashed rounded-theme cursor-pointer focus-within:outline-2 focus-within:outline-accent ${over ? 'border-accent bg-raised' : 'border-control hover:border-ink'}`}>
      <Upload size={22} className="flex-none" />
      <span>{children}</span>
      <input type="file" className="visually-hidden" multiple={multiple} accept={accept} onChange={(e) => { onFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
    </label>
  );
}

const BLANK = { title: '', bpm: '140', musical_key: 'C Minor', genre: 'Trap', mood: '', tags: '', description: '', featured: false, is_vault: false, release_at: '' };
const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'].flatMap((n) => [`${n} Minor`, `${n} Major`]);

function Editor({ beat, onClose, onSaved }: { beat: AdminBeat | null; onClose: () => void; onSaved: () => void }) {
  const { call, notify } = useAdmin();
  const [f, setF] = useState(() => (beat ? { title: beat.title, bpm: String(beat.bpm), musical_key: beat.musical_key, genre: beat.genre, mood: beat.mood, tags: beat.tags.join(', '), description: beat.description, featured: beat.featured, is_vault: beat.is_vault, release_at: toLocalInput(beat.release_at) } : BLANK));
  const [files, setFiles] = useState<Files>({});
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const coverUrl = useMemo(() => (files.coverFile ? URL.createObjectURL(files.coverFile) : ''), [files.coverFile]);
  useEffect(() => () => { if (coverUrl) URL.revokeObjectURL(coverUrl); }, [coverUrl]);
  const has: Record<Slot, boolean> = { coverFile: Boolean(beat), previewFile: Boolean(beat?.has_preview), mp3File: Boolean(beat?.has_mp3), wavFile: Boolean(beat?.has_wav), zipFile: Boolean(beat?.has_zip) };
  const sold = beat?.status === 'sold_exclusively';

  const add = (list: File[]) => {
    const next = { ...files };
    let name: ReturnType<typeof parseName> | null = null;
    for (const file of list) {
      const slot = slotFor(file);
      if (!slot) { notify(`${file.name} is not a supported file.`, true); continue; }
      next[slot] = file;
      if (slot !== 'coverFile') name ||= parseName(file.name);
    }
    setFiles(next);
    if (!beat && name) set({ title: f.title || name.title, bpm: name.bpm ? String(name.bpm) : f.bpm, musical_key: name.key || f.musical_key });
  };
  const save = async (publish: boolean) => {
    setError('');
    setProgress(0);
    const form = new FormData();
    for (const [k, v] of Object.entries(f)) form.append(k, k === 'release_at' ? fromLocalInput(String(v)) : String(v));
    if (!beat) form.append('status', publish ? 'published' : 'draft');
    for (const [slot, file] of Object.entries(files)) if (file) form.append(slot, file);
    try {
      await call(beat ? `/beats/${beat.id}` : '/beats', { method: beat ? 'PATCH' : 'POST', body: form, onProgress: setProgress });
      if (beat && publish && beat.status === 'draft') await call(`/beats/${beat.id}/status`, { body: { action: 'publish' } });
      notify(publish ? `${f.title} is saved and published.` : `${f.title} is saved.`);
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setProgress(null);
    }
  };
  return (
    <Sheet open onClose={onClose} title={beat ? `Edit ${beat.title}` : 'Add a beat'} wide>
      <form onSubmit={(e) => { e.preventDefault(); void save(!beat || beat.status === 'draft'); }}>
        {error && <p role="alert" className="notice notice-bad mb-6">{error}</p>}
        <DropZone onFiles={add}><span className="font-medium">Drop all files of this beat here</span><span className="block text-sm text-muted">They sort themselves by name. The preview needs “tagged” or “preview” in its name.</span></DropZone>
        <ul className="mt-4 border-t border-line">
          {SLOTS.map(([slot, label, accept, hint]) => {
            const locked = sold && slot !== 'coverFile' && slot !== 'previewFile';
            return (
              <li key={slot} className="flex items-center gap-3 border-b border-line min-h-14 py-1.5">
                {slot === 'coverFile' && (coverUrl || beat) ? (coverUrl ? <img src={coverUrl} alt="" className="w-10 h-10 object-cover" /> : <Cover url={beat!.cover_url} sizes="40px" className="w-10" />) : <span className="w-10 grid place-items-center">{files[slot] || has[slot] ? <Check size={18} className="text-accent" /> : null}</span>}
                <span className="flex-1 min-w-0"><span className="font-medium">{label}</span><span className="block text-sm text-muted truncate">{files[slot] ? `${files[slot]!.name}, ${fileSize(files[slot]!.size)}` : locked ? 'Locked, because a customer owns it' : has[slot] ? 'Uploaded' : hint}</span></span>
                {files[slot] && <button type="button" className="icon-btn" aria-label={`Do not upload ${files[slot]!.name}`} onClick={() => setFiles({ ...files, [slot]: undefined })}><X size={18} /></button>}
                {!locked && <label className="btn btn-sm btn-line focus-within:outline-2 focus-within:outline-accent">{files[slot] || has[slot] ? 'Replace' : 'Choose'}<span className="visually-hidden"> {label}</span><input type="file" accept={accept} className="visually-hidden" onChange={(e) => e.target.files?.[0] && setFiles({ ...files, [slot]: e.target.files[0] })} /></label>}
              </li>
            );
          })}
        </ul>
        <div className="mt-7 grid grid-cols-2 gap-x-4 gap-y-5">
          <div className="col-span-2"><Field label="Title"><input className="input" required maxLength={120} value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field></div>
          <Field label="BPM"><input className="input num" type="number" required min={40} max={260} value={f.bpm} onChange={(e) => set({ bpm: e.target.value })} /></Field>
          <Field label="Key"><input className="input" required list="keys" maxLength={40} value={f.musical_key} onChange={(e) => set({ musical_key: e.target.value })} /></Field>
          <datalist id="keys">{KEYS.map((k) => <option key={k} value={k} />)}</datalist>
          <Field label="Genre"><input className="input" required maxLength={60} value={f.genre} onChange={(e) => set({ genre: e.target.value })} /></Field>
          <Field label="Mood" hint="Separate with commas"><input className="input" maxLength={80} value={f.mood} onChange={(e) => set({ mood: e.target.value })} /></Field>
          <div className="col-span-2"><Field label="Tags" hint="Separate with commas"><input className="input" maxLength={400} value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Field></div>
          <div className="col-span-2"><Field label="Description"><textarea className="input" maxLength={1200} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field></div>
          <div className="col-span-2"><Field label="Release date" hint="Leave empty to release right away. A future date keeps the beat hidden until then."><input className="input num" type="datetime-local" value={f.release_at} onChange={(e) => set({ release_at: e.target.value })} /></Field></div>
          <label className="col-span-2 flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={f.featured} onChange={(e) => set({ featured: e.target.checked })} /><span>Feature on the home page<span className="block text-sm text-muted">Replaces the current featured beat.</span></span></label>
          <label className="col-span-2 flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={f.is_vault} onChange={(e) => set({ is_vault: e.target.checked })} /><span>Vault only<span className="block text-sm text-muted">Never shown in the store. You share it through a private vault.</span></span></label>
        </div>
        {progress !== null && <div role="status" className="mt-6"><div className="h-1.5 bg-raised"><div className="h-full bg-accent" style={{ width: `${progress * 100}%` }} /></div><p className="mt-2 text-sm text-muted num">{progress < 1 ? `Uploading, ${Math.round(progress * 100)}%` : 'Reading the audio and drawing the waveform'}</p></div>}
        <div className="mt-7 flex flex-wrap gap-3">
          <button className="btn btn-primary" disabled={progress !== null}>{!beat || beat.status === 'draft' ? 'Save and publish' : 'Save changes'}</button>
          {(!beat || beat.status === 'draft') && <button type="button" className="btn btn-line" disabled={progress !== null || !f.title.trim()} onClick={() => save(false)}>Save as draft</button>}
        </div>
      </form>
      {beat && <Section title="More"><div className="flex flex-wrap gap-2.5"><Extra beat={beat} done={() => { onSaved(); onClose(); }} /></div></Section>}
    </Sheet>
  );
}

function Extra({ beat, done }: { beat: AdminBeat; done: () => void }) {
  const { call, run } = useAdmin();
  const act = async (body: () => Promise<unknown>, text: string) => { if (await run(body, text)) done(); };
  return (
    <>
      {beat.status !== 'sold_exclusively' && <button type="button" className="btn btn-sm btn-line" onClick={() => act(() => call(`/beats/${beat.id}/duplicate`, { method: 'POST' }), 'A draft with the same details was created. Its audio files are empty.')}>Copy details to a new draft</button>}
      {beat.status === 'published' && <button type="button" className="btn btn-sm btn-line" onClick={() => act(() => call(`/beats/${beat.id}/status`, { body: { action: 'archive' } }), 'Archived.')}>Archive</button>}
      {beat.status === 'sold_exclusively' ? (
        <Confirm label="Put back on sale" question="Only possible if no customer owns it." action="Put back" danger={false} onConfirm={() => act(() => call(`/beats/${beat.id}/status`, { body: { action: 'restore' } }), 'Back in the store.')} />
      ) : <Confirm label="Mark as sold elsewhere" question="It leaves the store at once." action="Mark as sold" onConfirm={() => act(() => call(`/beats/${beat.id}/status`, { body: { action: 'mark_sold' } }), 'Marked as sold.')} />}
    </>
  );
}

interface Group { id: string; title: string; bpm: string; key: string; files: Files; state: 'ready' | 'busy' | 'done' | 'error'; note: string }

/** Drop a whole folder: files with the same name become one draft. */
function Batch({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { call, notify } = useAdmin();
  const [groups, setGroups] = useState<Group[]>([]);
  const [genre, setGenre] = useState('Trap');
  const [busy, setBusy] = useState(false);
  const live = useRef(groups);
  live.current = groups;
  const patch = (id: string, p: Partial<Group>) => setGroups((g) => g.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const add = (list: File[]) => {
    const next = groups.map((g) => ({ ...g, files: { ...g.files } }));
    for (const file of list) {
      const slot = slotFor(file);
      if (!slot) { notify(`${file.name} was skipped.`, true); continue; }
      const n = parseName(file.name);
      const id = n.title.toLowerCase() || file.name;
      let g = next.find((x) => x.id === id);
      if (!g) next.push((g = { id, title: n.title || file.name, bpm: '', key: '', files: {}, state: 'ready', note: '' }));
      g.files[slot] = file;
      if (n.bpm) g.bpm ||= String(n.bpm);
      if (n.key) g.key ||= n.key;
    }
    setGroups(next);
  };
  const upload = async () => {
    setBusy(true);
    let saved = 0;
    for (const g of live.current.filter((x) => x.state !== 'done')) {
      patch(g.id, { state: 'busy', note: '' });
      const form = new FormData();
      Object.entries({ title: g.title, bpm: g.bpm || '140', musical_key: g.key || 'C Minor', genre, status: 'draft' }).forEach(([k, v]) => form.append(k, v));
      for (const [slot, file] of Object.entries(g.files)) if (file) form.append(slot, file);
      try {
        await call('/beats', { body: form, onProgress: (r) => patch(g.id, { note: `${Math.round(r * 100)}%` }) });
        patch(g.id, { state: 'done', note: 'Draft saved' });
        saved++;
      } catch (err) {
        patch(g.id, { state: 'error', note: (err as Error).message });
      }
    }
    setBusy(false);
    if (saved) { notify(`${saved} ${saved === 1 ? 'draft' : 'drafts'} saved.`); onSaved(); }
  };
  const left = groups.filter((g) => g.state !== 'done').length;
  return (
    <Sheet open onClose={onClose} title="Upload several beats" wide>
      <DropZone onFiles={add}><span className="font-medium">Drop the files of all beats here</span><span className="block text-sm text-muted">Files with the same name belong together, for example “Night Shift 142bpm F#min tagged.mp3”, “Night Shift.wav” and “Night Shift.zip”.</span></DropZone>
      {groups.length > 0 && (
        <>
          <ul className="mt-6 border-t border-line">
            {groups.map((g) => (
              <li key={g.id} className="border-b border-line py-4">
                <div className="grid gap-2.5 grid-cols-[1fr_auto] sm:grid-cols-[1fr_84px_124px_auto] items-center">
                  <input className="input max-sm:col-span-1" aria-label="Title" value={g.title} disabled={g.state === 'done'} onChange={(e) => patch(g.id, { title: e.target.value })} />
                  <input className="input num max-sm:order-3" aria-label={`BPM of ${g.title}`} type="number" placeholder="140" value={g.bpm} disabled={g.state === 'done'} onChange={(e) => patch(g.id, { bpm: e.target.value })} />
                  <input className="input max-sm:order-3" aria-label={`Key of ${g.title}`} placeholder="C Minor" list="keys2" value={g.key} disabled={g.state === 'done'} onChange={(e) => patch(g.id, { key: e.target.value })} />
                  <button type="button" className="icon-btn" aria-label={`Leave out ${g.title}`} onClick={() => setGroups(groups.filter((x) => x !== g))}><X size={18} /></button>
                </div>
                <p className={`mt-2 text-sm ${g.state === 'error' ? 'text-danger' : 'text-muted'}`} role={g.state === 'error' ? 'alert' : undefined}>
                  {g.note || SLOTS.map(([slot, label]) => (g.files[slot] ? label : null)).filter(Boolean).join(', ')}
                </p>
              </li>
            ))}
          </ul>
          <datalist id="keys2">{KEYS.map((k) => <option key={k} value={k} />)}</datalist>
          <div className="mt-6 flex flex-wrap items-end gap-4">
            <div className="w-52"><Field label="Genre for all"><input className="input" value={genre} onChange={(e) => setGenre(e.target.value)} /></Field></div>
            {left > 0 ? <button type="button" className="btn btn-primary" disabled={busy} onClick={upload}>{busy ? 'Uploading' : `Save ${left} as ${left === 1 ? 'a draft' : 'drafts'}`}</button> : <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}
          </div>
        </>
      )}
    </Sheet>
  );
}
