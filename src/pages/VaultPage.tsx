import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { visitorId } from '../lib/store';
import { usePlayer, type Track } from '../lib/player';
import { clock, longDate } from '../lib/format';
import { Cover, Field, Mark, PlayButton } from '../components/ui';
import { Waveform } from '../components/Waveform';

interface VaultTrack {
  id: string; title: string; bpm: number; musical_key: string; genre: string; mood: string; cover_url: string;
  duration_sec: number | null; waveform: number[]; stream_url: string; download_url: string | null;
}
interface VaultView {
  locked: boolean; title: string; recipient_name: string; message: string; expires_at: string | null; allow_download: boolean; tracks: VaultTrack[];
}

const headers = () => ({ 'x-visitor': visitorId() });

/** A private listening room. No store navigation, no cart and no prices. */
export function VaultPage({ token }: { token: string }) {
  const storeKey = `dil0.vault.${token.slice(0, 12)}`;
  const [opened, setOpened] = useState<{ key: string; vault: VaultView } | null>(null);
  const load = useAsync(() => {
    let key = '';
    try { key = sessionStorage.getItem(storeKey) || ''; } catch { /* asks for the password again */ }
    return api<VaultView>(`/api/vault/${encodeURIComponent(token)}${key ? `?key=${encodeURIComponent(key)}` : ''}`, { headers: headers() });
  }, [token]);
  const vault = opened?.vault || (load.data?.locked === false ? load.data : null);

  return (
    <div className="min-h-svh flex flex-col">
      <header className="wrap h-[72px] flex items-center gap-2.5 flex-none"><Mark size={24} /><span className="font-semibold tracking-[-0.02em]">prod.dil0</span></header>
      <main id="main" className="wrap flex-1 pb-24">
        {vault ? <Room vault={vault} token={token} /> : load.data?.locked ? (
          <Unlock token={token} onOpen={(v) => { try { sessionStorage.setItem(storeKey, v.key); } catch { /* optional */ } setOpened(v); }} />
        ) : load.error ? (
          <div className="pt-[12vh]">
            <h1 className="display text-[length:var(--step-1)]">{load.error instanceof ApiError && load.error.status === 404 ? 'This link has closed' : 'The room could not load'}</h1>
            <p className="mt-5 text-lg text-muted prose-measure">{load.error.message}</p>
            {!(load.error instanceof ApiError && load.error.status === 404) && <button type="button" className="btn btn-primary mt-8" onClick={load.refresh}>Try again</button>}
          </div>
        ) : <div className="pt-16" aria-busy="true"><div className="skeleton h-[50vh]" /></div>}
      </main>
    </div>
  );
}

function Unlock({ token, onOpen }: { token: string; onOpen: (v: { key: string; vault: VaultView }) => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="pt-[12vh] max-w-[420px]"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          onOpen(await api(`/api/vault/${encodeURIComponent(token)}/unlock`, { body: { password }, headers: headers() }));
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <h1 className="display text-[length:var(--step-1)]">Private</h1>
      <p className="mt-4 mb-8 text-lg text-muted">Enter the password that came with your link.</p>
      <Field label="Password" error={error}><input className="input" type="password" autoComplete="off" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <button className="btn btn-primary mt-5" disabled={busy}>{busy ? 'Opening' : 'Open'}</button>
    </form>
  );
}

function Room({ vault, token }: { vault: VaultView; token: string }) {
  const tracks = useMemo<Track[]>(() => vault.tracks.map((t) => ({
    id: `vault-${t.id}`, title: t.title, subtitle: `${t.bpm} BPM, ${t.musical_key}`, cover: t.cover_url, src: t.stream_url, duration: t.duration_sec || 0, waveform: t.waveform, href: '',
    onListen: () => void api(`/api/vault/${encodeURIComponent(token)}/tracks/${t.id}/played${t.stream_url.includes('?') ? t.stream_url.slice(t.stream_url.indexOf('?')) : ''}`, { method: 'POST', headers: headers() }).catch(() => undefined),
  })), [vault, token]);
  const current = usePlayer((s) => s.track?.id);
  return (
    <>
      <div className="pt-[8vh] pb-[7vh] grid gap-8 lg:grid-cols-[1.3fr_1fr] lg:items-end">
        <h1 className="display text-[length:var(--step-hero)] break-words">{vault.title}</h1>
        <div className="lg:pb-3">
          {vault.recipient_name && <p className="font-semibold text-lg">For {vault.recipient_name}</p>}
          {vault.message && <p className="mt-2 text-lg whitespace-pre-wrap prose-measure">{vault.message}</p>}
          <p className="mt-4 text-muted">Private and not for sharing.{vault.expires_at ? ` Open until ${longDate(vault.expires_at)}.` : ''}</p>
        </div>
      </div>
      {tracks.length === 0 && <p className="border-t border-line pt-8 text-lg">There is no music in this room yet.</p>}
      <ul className={tracks.length ? 'border-t border-line' : ''}>
        {vault.tracks.map((t, i) => (
          <li key={t.id} className="border-b border-line py-6 lg:py-8 grid gap-x-6 lg:gap-x-10 gap-y-4 grid-cols-[96px_1fr_auto] lg:grid-cols-[150px_minmax(0,1fr)_minmax(0,1.3fr)_auto] items-center">
            <div className="relative"><Cover url={t.cover_url} title={t.title} sizes="150px" className="w-full" /><PlayButton track={tracks[i]} queue={tracks} className="absolute left-2.5 bottom-2.5" /></div>
            <div className="min-w-0">
              <h2 className={`display text-[length:var(--step-2)] break-words ${current === tracks[i].id ? 'text-accent' : ''}`}>{t.title}</h2>
              <p className="num mt-1.5 text-muted">{t.bpm} BPM, {t.musical_key}{t.duration_sec ? `, ${clock(t.duration_sec)}` : ''}</p>
            </div>
            <Waveform track={tracks[i]} queue={tracks} bars={120} className="h-14 max-lg:col-span-3 max-lg:row-start-2" />
            {t.download_url ? <a href={t.download_url} className="icon-btn text-ink" aria-label={`Download ${t.title}`}><Download size={21} /></a> : <span />}
          </li>
        ))}
      </ul>
    </>
  );
}
