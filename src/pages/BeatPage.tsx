import { useMemo } from 'react';
import { api, ApiError } from '../lib/api';
import { cart, putInCart, toTrack, useStore } from '../lib/store';
import { buyNow, openCart } from '../lib/checkout';
import { addToQueue, usePlayer } from '../lib/player';
import { clock, longDate, money } from '../lib/format';
import { useAsync } from '../lib/useAsync';
import { BeatList } from '../components/Catalog';
import { Waveform } from '../components/Waveform';
import { A, Cover, FavoriteButton, PlayButton, ShareButton } from '../components/ui';
import { Message } from './Message';

export function BeatPage({ slug }: { slug: string }) {
  const { beats, licenses, site } = useStore();
  const beat = beats.find((b) => b.slug === slug || b.id === slug);
  const inCart = cart.use().find((c) => c.beatId === beat?.id)?.license;
  const queued = usePlayer((s) => Boolean(beat && s.queue.some((t) => t.id === beat.id)));

  // A beat that is not in the public list was sold, taken down or never existed. The server says which.
  const missing = useAsync(async () => {
    if (beat) return null;
    try {
      await api(`/api/beats/${encodeURIComponent(slug)}`);
      return null;
    } catch (err) {
      return err as ApiError;
    }
  }, [slug, Boolean(beat)]);

  const related = useMemo(() => {
    if (!beat) return [];
    const score = (b: typeof beat) => (b.genre === beat.genre ? 3 : 0) + b.tags.filter((t) => beat.tags.includes(t)).length + (b.musical_key === beat.musical_key ? 1 : 0) - Math.abs(b.bpm - beat.bpm) / 20;
    return beats.filter((b) => b.id !== beat.id).sort((a, b) => score(b) - score(a)).slice(0, 3);
  }, [beat, beats]);

  if (!beat) {
    if (missing.loading) return <div className="wrap py-20" aria-busy="true"><div className="skeleton h-[60vh]" /></div>;
    const sold = missing.data?.data.reason === 'sold_exclusively';
    return (
      <>
        <Message
          title={sold ? `${missing.data?.data.title} is sold` : 'This beat is not available'}
          text={sold ? 'Another artist bought the exclusive license, so it left the store for good. These are still open.' : 'The link may be old, or the beat was taken down.'}
          action={{ href: '/#catalog', label: 'Browse beats' }}
        />
        {beats.length > 0 && <div className="wrap pb-[var(--section)]"><BeatList beats={beats.slice(0, 3)} /></div>}
      </>
    );
  }

  const track = toTrack(beat);
  const queue = beats.map(toTrack);
  return (
    <>
      <article className="wrap pt-6 lg:pt-10 grid gap-8 lg:gap-14 xl:gap-20 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <Cover url={beat.cover_url} title={beat.title} sizes="(min-width:1024px) 42vw, 94vw" eager className="w-full lg:sticky lg:top-[calc(var(--header)+2rem)]" style={{ viewTransitionName: 'cover' }} />
        </div>
        <div className="min-w-0">
          <h1 className="display text-[length:var(--step-1)] break-words">{beat.title}</h1>
          <div className="mt-7 flex items-center gap-5">
            <PlayButton track={track} queue={queue} size="lg" />
            <Waveform track={track} queue={queue} bars={130} className="h-16" />
          </div>
          <dl className="num mt-8 grid grid-cols-2 sm:grid-cols-4 gap-y-5 border-y border-line py-5">
            {[['Tempo', `${beat.bpm} BPM`], ['Key', beat.musical_key], ['Preview', clock(beat.duration_sec)], ['Released', longDate(beat.released_at)]].map(([k, v]) => (
              <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-medium">{v}</dd></div>
            ))}
          </dl>
          {beat.description && <p className="mt-6 text-lg prose-measure">{beat.description}</p>}
          <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-muted" aria-label="Genre, mood and tags">
            <li><A href={`/?genre=${encodeURIComponent(beat.genre)}#catalog`} className="link">{beat.genre}</A></li>
            {beat.mood.split(/[·,]/).map((m) => m.trim()).filter(Boolean).map((m) => <li key={m}><A href={`/?mood=${encodeURIComponent(m)}#catalog`} className="link">{m}</A></li>)}
            {beat.tags.map((t) => <li key={t}><A href={`/?tag=${encodeURIComponent(t)}#catalog`} className="link">{t}</A></li>)}
          </ul>
          <div className="mt-6 -ml-3 flex flex-wrap items-center gap-1">
            <FavoriteButton id={beat.id} title={beat.title} />
            <ShareButton path={`/beat/${beat.slug}`} title={beat.title} />
            <button type="button" className="btn btn-quiet ml-2" disabled={queued} onClick={() => addToQueue(track)}>{queued ? 'In the queue' : 'Add to queue'}</button>
          </div>

          <section aria-labelledby="license-this" className="mt-10">
            <h2 id="license-this" className="font-semibold text-xl">License this beat</h2>
            {!beat.purchasable && <p className="notice mt-4">{beat.unavailable_reason}</p>}
            {beat.is_reserved && <p className="notice mt-4" role="status">Another artist is checking out an exclusive license right now. If they do not finish, the beat opens again within 15 minutes.</p>}
            <ul className="mt-4 grid gap-4">
              {licenses.map((l) => (
                <li key={l.slug} className={`card p-5 sm:p-6 grid gap-4 sm:grid-cols-[1fr_auto] sm:items-start ${l.slug === 'exclusive_lease' ? 'border-accent-2/45!' : ''}`}>
                  <div>
                    <h3 className="title text-[1.0625rem]">{l.name} <span className={`num ml-2 ${l.slug === 'exclusive_lease' ? 'text-accent-2' : 'text-accent'}`}>{money(l.price_usd)}</span></h3>
                    <p className="mt-1">{l.slug === 'exclusive_lease' ? site.exclusive_badge_text : site.basic_badge_text}</p>
                    <p className="mt-1 text-muted">{l.included_files.join(', ')}</p>
                    <p className="mt-1 text-muted">{l.terms.audio_streams_limit}</p>
                  </div>
                  {beat.purchasable && (
                    <div className="flex sm:flex-col gap-2.5">
                      <button type="button" className="btn btn-primary max-sm:flex-1" disabled={beat.is_reserved} onClick={() => buyNow(beat, l.slug)}>Buy</button>
                      <button type="button" className="btn btn-line max-sm:flex-1" aria-pressed={inCart === l.slug} onClick={() => (inCart === l.slug ? openCart() : putInCart({ beatId: beat.id, license: l.slug }))}>{inCart === l.slug ? 'In cart' : 'Add to cart'}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <A href="/licenses" className="btn btn-quiet mt-3">Compare every term</A>
          </section>
        </div>
      </article>
      {related.length > 0 && (
        <section aria-labelledby="related" className="wrap py-[var(--section)]">
          <h2 id="related" className="display text-[length:var(--step-2)] mb-7">Close to this one</h2>
          <BeatList beats={related} view="grid" />
        </section>
      )}
    </>
  );
}
