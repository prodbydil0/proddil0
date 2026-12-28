import { useStore, toTrack } from '../lib/store';
import { replaceQuery, useLocation } from '../lib/router';
import { buyNow } from '../lib/checkout';
import { clock, money } from '../lib/format';
import { A, Cover, FavoriteButton, PlayButton, ShareButton, Sheet } from './ui';
import { CartButton } from './Catalog';
import { Waveform } from './Waveform';

/** Quick look at one beat without leaving the page: /?beat=name */
export function TrackDrawer() {
  const { params } = useLocation();
  const { beats, licenses } = useStore();
  const slug = params.get('beat');
  const beat = slug ? beats.find((b) => b.slug === slug) : undefined;
  const close = () => {
    const next = new URLSearchParams(window.location.search);
    next.delete('beat');
    replaceQuery(next);
  };
  if (!beat) return null;
  const track = toTrack(beat);
  const queue = beats.map(toTrack);
  return (
    <Sheet open onClose={close} title={beat.title}>
      <div className="zoom rounded-theme"><Cover url={beat.cover_url} title={beat.title} sizes="(min-width:640px) 480px, 92vw" eager className="w-full aspect-[16/10]! rounded-none" /></div>
      <div className="mt-6 flex items-center gap-5">
        <PlayButton track={track} queue={queue} size="lg" />
        <Waveform track={track} queue={queue} bars={90} className="h-16" />
      </div>
      <dl className="num mt-6 grid grid-cols-3 gap-3 text-center">
        {[['Tempo', `${beat.bpm} BPM`], ['Key', beat.musical_key], ['Preview', clock(beat.duration_sec)]].map(([k, v]) => (
          <div key={k} className="card py-3"><dt className="text-[0.8125rem] text-muted font-[family-name:var(--font-body)] tracking-normal">{k}</dt><dd className="mt-0.5">{v}</dd></div>
        ))}
      </dl>
      <p className="mt-5 text-muted">{beat.genre}, {beat.mood.replace(/\s*[·,]\s*/g, ', ').toLowerCase()}</p>
      {beat.description && <p className="mt-2 text-pretty">{beat.description}</p>}
      {beat.purchasable ? (
        <div className="mt-7 grid gap-2.5">
          <CartButton beat={beat} solid />
          {!beat.is_reserved && (
            <div className="grid sm:grid-cols-2 gap-2.5">
              {licenses.map((l) => (
                <button key={l.slug} type="button" className={`btn ${l.slug === 'exclusive_lease' ? 'btn-rose' : 'btn-line'}`} onClick={() => { close(); buyNow(beat, l.slug); }}>
                  Buy {l.slug === 'exclusive_lease' ? 'Exclusive' : 'Basic'} <span className="num">{money(l.price_usd)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : <p className="notice mt-6">{beat.unavailable_reason}</p>}
      <div className="mt-5 flex items-center gap-1 -ml-2">
        <FavoriteButton id={beat.id} title={beat.title} />
        <ShareButton path={`/?beat=${beat.slug}`} title={beat.title} />
        <A href={`/beat/${beat.slug}`} className="btn btn-quiet ml-3">Open the beat page</A>
      </div>
    </Sheet>
  );
}
