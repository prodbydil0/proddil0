import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, LayoutGrid, List, Search, ShoppingBag, SlidersHorizontal, X } from 'lucide-react';
import type { Beat } from '../types';
import { cart, catalogView, favorites, putInCart, toTrack, useStore } from '../lib/store';
import { replaceQuery, useLocation, navigate } from '../lib/router';
import { buyNow, openCart, openLicense } from '../lib/checkout';
import { usePlayer, type Track } from '../lib/player';
import { clock, money } from '../lib/format';
import { A, Cover, Equalizer, FavoriteButton, PlayButton, Sheet } from './ui';

const SORTS = { new: 'Newest', popular: 'Most played', az: 'Title, A to Z', slow: 'BPM, low to high', fast: 'BPM, high to low' } as const;
type Sort = keyof typeof SORTS;

/** One tap puts the Basic Lease in the cart. The license can still be changed there. */
export function CartButton({ beat, className = '', compact = false, solid = false }: { beat: Beat; className?: string; compact?: boolean; solid?: boolean }) {
  const { licenses } = useStore();
  const saved = cart.use().find((c) => c.beatId === beat.id);
  const price = licenses.find((l) => l.slug === (saved?.license || 'basic_lease'))?.price_usd ?? 0;
  if (!beat.purchasable) return <A href={`/beat/${beat.slug}`} className={`btn btn-line text-muted ${className}`}>{beat.is_demo_track ? 'Demo track' : 'Details'}</A>;
  if (beat.is_reserved) return <button type="button" className={`btn btn-line ${className}`} onClick={() => openLicense(beat)}>On hold</button>;
  if (saved) return <button type="button" className={`btn btn-line ${className}`} aria-pressed="true" onClick={openCart} aria-label={`In cart: ${beat.title}. Open the cart`}><Check size={17} strokeWidth={2.4} className="animate-[pop_.35s_var(--ease)]" />In cart</button>;
  return (
    <button type="button" className={`btn ${solid ? 'btn-primary' : 'btn-soft'} ${className}`} onClick={() => putInCart({ beatId: beat.id, license: 'basic_lease' })} aria-label={`${compact ? money(price) : 'Add to cart'}: ${compact ? 'add ' : ''}${beat.title}${compact ? ' to cart' : `, ${money(price)}`}`}>
      <ShoppingBag size={16} strokeWidth={2.1} className={compact ? 'max-sm:hidden' : ''} />{compact ? <span className="num">{money(price)}</span> : 'Add to cart'}
    </button>
  );
}

/** The drawer with waveform and licenses. It lives in the address (/?beat=name), so it can be shared. */
export function openTrack(slug: string) {
  const next = new URLSearchParams(window.location.search);
  next.set('beat', slug);
  replaceQuery(next);
}

/** Keeps the cover in place while the beat page opens around it, in browsers that support it. */
function openBeat(e: React.MouseEvent<HTMLAnchorElement>, slug: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const cover = e.currentTarget.closest('[data-beat]')?.querySelector<HTMLElement>('img');
  if (cover) cover.style.viewTransitionName = 'cover';
  navigate(`/beat/${slug}`, { transition: true });
}

function InspectButton({ beat, className = '' }: { beat: Beat; className?: string }) {
  return (
    <button type="button" className={className} aria-haspopup="dialog" aria-label={`Waveform and details of ${beat.title}`} title="Waveform and details" onClick={() => openTrack(beat.slug)}>
      <AudioLines size={19} strokeWidth={1.75} />
    </button>
  );
}

const LIST_COLUMNS = 'grid-cols-[auto_minmax(0,1fr)_auto] md:grid-cols-[1.5rem_auto_minmax(0,1fr)_5rem_auto] lg:grid-cols-[1.5rem_112px_minmax(0,1fr)_5rem_5.5rem_3.5rem_3.5rem_10.25rem] xl:grid-cols-[1.5rem_112px_minmax(0,1fr)_5rem_6rem_4rem_4rem_18.75rem]';

function Row({ beat, track, queue, index }: { beat: Beat; track: Track; queue: Track[]; index: number }) {
  const active = usePlayer((s) => s.track?.id === beat.id);
  const playing = usePlayer((s) => s.playing && s.track?.id === beat.id);
  return (
    <li data-beat={beat.slug} className={`group grid items-center gap-x-3.5 lg:gap-x-5 px-2 sm:px-3 py-2.5 border-b border-line last:border-b-0 transition-colors ${LIST_COLUMNS} ${active ? 'bg-raised' : 'hover:bg-raised/60'}`}>
      <span className="num text-sm text-muted text-right max-md:hidden">{active ? <Equalizer on={playing} /> : index + 1}</span>
      <div className="flex items-center gap-3">
        <PlayButton track={track} queue={queue} className="max-sm:absolute max-sm:z-[1] max-sm:ml-1.5 max-sm:bg-bg/80" />
        <div className="zoom rounded-[10px] w-14"><Cover url={beat.cover_url} sizes="56px" className="w-14 rounded-none" /></div>
      </div>
      <div className="min-w-0">
        <h3 className="title text-[0.9375rem] sm:text-base truncate">
          <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} className={`hover:text-accent transition-colors ${active ? 'text-accent' : ''}`}>{beat.title}</A>
        </h3>
        <p className="text-sm text-muted truncate"><span className="md:hidden num">{beat.bpm} · {beat.musical_key}</span><span className="max-md:hidden">{beat.genre}</span></p>
      </div>
      <span className="num text-sm max-md:hidden">{beat.bpm} <span className="text-muted">BPM</span></span>
      <span className="num text-sm max-lg:hidden">{beat.musical_key}</span>
      <span className="num text-sm text-muted max-lg:hidden">{beat.play_count}<span className="visually-hidden"> plays</span></span>
      <span className="num text-sm text-muted max-lg:hidden">{clock(beat.duration_sec)}</span>
      <div className="flex items-center justify-end gap-1.5">
        <InspectButton beat={beat} className="icon-btn max-sm:hidden" />
        <FavoriteButton id={beat.id} title={beat.title} className="max-xl:hidden" />
        {beat.purchasable && !beat.is_reserved && <button type="button" className="btn btn-rose btn-sm max-xl:hidden" onClick={() => buyNow(beat, 'exclusive_lease')} aria-label={`Exclusive license for ${beat.title}`}>Exclusive</button>}
        <CartButton beat={beat} compact className="btn-sm lg:min-w-[6.75rem]" />
      </div>
    </li>
  );
}

function Card({ beat, track, queue }: { beat: Beat; track: Track; queue: Track[] }) {
  const { licenses, site } = useStore();
  const active = usePlayer((s) => s.track?.id === beat.id);
  const playing = usePlayer((s) => s.playing && s.track?.id === beat.id);
  const price = (slug: string) => licenses.find((l) => l.slug === slug)?.price_usd ?? 0;
  return (
    <li data-beat={beat.slug} className={`group reveal card min-w-0 flex flex-col overflow-hidden transition-colors duration-300 ${active ? 'border-accent/70' : 'hover:border-accent/45'}`}>
      <div className="relative zoom">
        <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} tabIndex={-1} aria-hidden="true" className="block">
          <Cover url={beat.cover_url} sizes="(min-width:1400px) 420px, (min-width:1024px) 31vw, 47vw" className="w-full rounded-none" />
          <span className="absolute inset-0 bg-gradient-to-t from-surface/70 via-transparent to-transparent" />
        </A>
        <PlayButton track={track} queue={queue} size="cover" className="absolute inset-0 m-auto" />
        <InspectButton beat={beat} className="icon-btn absolute right-2.5 bottom-2.5 bg-bg/80 text-ink hover:text-accent! max-sm:hidden" />
        <FavoriteButton id={beat.id} title={beat.title} className="absolute right-1.5 top-1.5 sm:right-2.5 sm:top-2.5 bg-bg/80 text-ink" />
        {active && <span className="absolute left-3.5 bottom-3.5"><Equalizer on={playing} /></span>}
      </div>
      <div className="flex flex-1 flex-col p-3 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h3 className="title text-[0.875rem] sm:text-[1.0625rem] line-clamp-2">
            <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} className={`hover:text-accent transition-colors ${active ? 'text-accent' : ''}`}>{beat.title}</A>
          </h3>
          <span className="num text-accent text-[1.0625rem] leading-tight max-sm:hidden">{money(price('basic_lease'))}</span>
        </div>
        <p className="num mt-1.5 text-[0.8125rem] text-muted">{beat.bpm} BPM · {beat.musical_key}<span className="max-sm:hidden"> · <span className="font-[family-name:var(--font-body)] tracking-normal">{beat.genre}</span></span></p>
        {beat.description && <p className="mt-2.5 text-sm text-ink/75 line-clamp-2 text-pretty max-sm:hidden">{beat.description}</p>}
        <div className="mt-auto pt-4 grid gap-2">
          <CartButton beat={beat} className="max-sm:min-h-11 max-sm:px-2 max-sm:text-sm" />
          {beat.purchasable && !beat.is_reserved && (
            <div className="grid grid-cols-2 gap-2 max-sm:hidden">
              <button type="button" className="btn btn-line btn-sm" onClick={() => buyNow(beat, 'basic_lease')} aria-label={`Buy ${site.basic_button_prefix} license for ${beat.title}`}>Buy {site.basic_button_prefix}</button>
              <button type="button" className="btn btn-rose btn-sm" onClick={() => buyNow(beat, 'exclusive_lease')} aria-label={`${site.exclusive_button_prefix} ${money(price('exclusive_lease'))}, license for ${beat.title}`}>{site.exclusive_button_prefix} <span className="num">{money(price('exclusive_lease'))}</span></button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function BeatList({ beats, view = 'list' }: { beats: Beat[]; view?: 'list' | 'grid' }) {
  const tracks = useMemo(() => beats.map(toTrack), [beats]);
  return view === 'list' ? (
    <div className="card overflow-hidden">
      <div aria-hidden="true" className={`max-lg:hidden grid gap-x-5 px-3 py-2.5 border-b border-line text-[0.8125rem] text-muted ${LIST_COLUMNS}`}>
        <span className="text-right">#</span><span /><span>Beat</span><span>Tempo</span><span>Key</span><span>Plays</span><span>Length</span><span />
      </div>
      <ol>{beats.map((b, i) => <Row key={b.id} beat={b} track={tracks[i]} queue={tracks} index={i} />)}</ol>
    </div>
  ) : (
    <ul className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6">{beats.map((b, i) => <Card key={b.id} beat={b} track={tracks[i]} queue={tracks} />)}</ul>
  );
}

const uniq = (list: string[]) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
const moodsOf = (b: Beat) => b.mood.split(/[·,/]/).map((m) => m.trim()).filter(Boolean);

function Select({ label, value, options, onChange }: { label: string; value: string; options: Array<[string, string]>; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function Catalog() {
  const { site, beats } = useStore();
  const { params } = useLocation();
  const favs = favorites.use();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  // Filters live in the address, so a filtered list can be shared, refreshed and reached with the back button.
  const f = {
    q: params.get('q') || '',
    genre: params.get('genre') || '',
    key: params.get('key') || '',
    mood: params.get('mood') || '',
    tag: params.get('tag') || '',
    min: params.get('min') || '',
    max: params.get('max') || '',
    fav: params.get('fav') === '1',
  };
  const sort: Sort = (params.get('sort') as Sort) in SORTS ? (params.get('sort') as Sort) : 'new';
  const view = catalogView.use();
  const update = (patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    replaceQuery(next);
  };
  const clear = () => update({ q: '', genre: '', key: '', mood: '', tag: '', min: '', max: '', fav: '' });

  const options = useMemo(
    () => ({ genres: uniq(beats.map((b) => b.genre)), keys: uniq(beats.map((b) => b.musical_key)), moods: uniq(beats.flatMap(moodsOf)), tags: uniq(beats.flatMap((b) => b.tags)) }),
    [beats],
  );

  const q = useDeferredValue(f.q.trim().toLowerCase());
  const shown = useMemo(() => {
    const words = q.split(/\s+/).filter(Boolean);
    const list = beats.filter((b) => {
      const text = `${b.title} ${b.genre} ${b.mood} ${b.musical_key} ${b.bpm} ${b.tags.join(' ')}`.toLowerCase();
      return (
        words.every((w) => text.includes(w)) &&
        (!f.genre || b.genre === f.genre) &&
        (!f.key || b.musical_key === f.key) &&
        (!f.mood || moodsOf(b).includes(f.mood)) &&
        (!f.tag || b.tags.includes(f.tag)) &&
        (!f.min || b.bpm >= Number(f.min)) &&
        (!f.max || b.bpm <= Number(f.max)) &&
        (!f.fav || favs.includes(b.id))
      );
    });
    const by: Record<Sort, (a: Beat, b: Beat) => number> = {
      new: (a, b) => b.released_at.localeCompare(a.released_at),
      popular: (a, b) => b.play_count - a.play_count,
      az: (a, b) => a.title.localeCompare(b.title),
      slow: (a, b) => a.bpm - b.bpm,
      fast: (a, b) => b.bpm - a.bpm,
    };
    return [...list].sort(by[sort]);
  }, [beats, q, f.genre, f.key, f.mood, f.tag, f.min, f.max, f.fav, sort, favs]);

  const active = [f.key, f.mood, f.tag, f.min || f.max, f.fav].filter(Boolean).length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || (e.target as HTMLElement).closest('input, textarea, select, dialog')) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const any: [string, string] = ['', 'Any'];
  const pairs = (list: string[]): Array<[string, string]> => [any, ...list.map((x): [string, string] => [x, x])];

  return (
    <section id="catalog" aria-labelledby="catalog-title" className="wrap py-[var(--section)] scroll-mt-[calc(var(--header)-1rem)]">
      <div className="reveal flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <h2 id="catalog-title" className="display text-[length:var(--step-1)]">
          {site.catalog_headline} <span role="status" className="num not-italic text-[0.42em] text-muted align-middle whitespace-nowrap">{shown.length === 1 ? '1 beat' : `${shown.length} beats`}</span>
        </h2>
        <div className="flex flex-1 basis-full lg:basis-auto flex-wrap items-center lg:justify-end gap-2">
          <div className="relative flex-1 basis-full sm:basis-[220px] lg:max-w-[300px]">
            <Search size={18} strokeWidth={1.75} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
            <input ref={search} type="search" value={f.q} onChange={(e) => update({ q: e.target.value })} placeholder={site.catalog_search_placeholder} aria-label="Search beats" className="input pl-10.5" />
          </div>
          <select className="input w-auto max-sm:flex-1 max-sm:min-w-0" aria-label="Sort by" value={sort} onChange={(e) => update({ sort: e.target.value === 'new' ? '' : e.target.value })}>
            {Object.entries(SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button type="button" className="btn btn-line min-h-12" onClick={() => setFiltersOpen(true)} aria-haspopup="dialog">
            <SlidersHorizontal size={17} strokeWidth={1.75} />Filter
            {active > 0 && <span className="num text-accent" aria-label={`${active} active`}>{active}</span>}
          </button>
          <div role="group" aria-label="Layout" className="flex rounded-[10px] border border-line p-0.5">
            {([['grid', 'Grid', LayoutGrid], ['list', 'List', List]] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" className="icon-btn w-10! h-10.5! aria-pressed:bg-raised" aria-pressed={view === id} aria-label={label} onClick={() => catalogView.set(id)}><Icon size={18} strokeWidth={1.75} /></button>
            ))}
          </div>
        </div>
      </div>

      <div role="group" aria-label="Genre" className="mt-7 -mx-[var(--gutter)] px-[var(--gutter)] flex gap-2 overflow-x-auto [scrollbar-width:none]">
        {['', ...options.genres].map((g) => (
          <button key={g || 'all'} type="button" aria-pressed={f.genre === g} onClick={() => update({ genre: g })} className="flex-none h-10 px-4 rounded-full border border-line text-sm font-medium text-ink/80 transition-colors hover:border-accent hover:text-ink aria-pressed:bg-accent aria-pressed:border-accent aria-pressed:text-on-accent">
            {g || 'All genres'}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-4 mb-6 empty:mb-3">
        {([['key', f.key], ['mood', f.mood], ['tag', f.tag]] as const).filter(([, v]) => v).map(([k, v]) => (
          <button key={k} type="button" className="btn btn-sm btn-line" onClick={() => update({ [k]: '' })} aria-label={`Remove filter ${v}`}>{v}<X size={15} /></button>
        ))}
        {(f.min || f.max) && <button type="button" className="btn btn-sm btn-line num" onClick={() => update({ min: '', max: '' })} aria-label="Remove tempo filter">{f.min || '0'} to {f.max || '260'} BPM<X size={15} /></button>}
        {f.fav && <button type="button" className="btn btn-sm btn-line" onClick={() => update({ fav: '' })} aria-label="Remove favorites filter">Favorites<X size={15} /></button>}
        {(active > 0 || f.q) && <button type="button" className="btn btn-quiet text-sm ml-1" onClick={clear}>Clear all</button>}
      </div>

      {shown.length ? (
        <BeatList beats={shown} view={view} />
      ) : (
        <div className="card py-20 px-6 text-center">
          <p className="text-lg">{beats.length ? site.catalog_empty_text : 'No beats are published right now.'}</p>
          {beats.length > 0 && <button type="button" className="btn btn-line mt-5" onClick={clear}>Show all beats</button>}
        </div>
      )}

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filter beats">
        <div className="grid gap-6">
          <Select label="Key" value={f.key} options={pairs(options.keys)} onChange={(key) => update({ key })} />
          <Select label="Mood" value={f.mood} options={pairs(options.moods)} onChange={(mood) => update({ mood })} />
          <Select label="Tag" value={f.tag} options={pairs(options.tags)} onChange={(tag) => update({ tag })} />
          <fieldset>
            <legend className="field-label">Tempo, BPM</legend>
            <div className="flex items-center gap-3">
              <input type="number" inputMode="numeric" min={40} max={260} placeholder="From" aria-label="Lowest BPM" className="input num" value={f.min} onChange={(e) => update({ min: e.target.value })} />
              <input type="number" inputMode="numeric" min={40} max={260} placeholder="To" aria-label="Highest BPM" className="input num" value={f.max} onChange={(e) => update({ max: e.target.value })} />
            </div>
          </fieldset>
          <label className="flex items-center gap-3 min-h-11">
            <input type="checkbox" className="w-5 h-5 accent-[var(--accent)]" checked={f.fav} onChange={(e) => update({ fav: e.target.checked ? '1' : '' })} />
            Only my favorites
          </label>
          <div className="flex gap-3 pt-2">
            <button type="button" className="btn btn-primary flex-1" onClick={() => setFiltersOpen(false)}>Show {shown.length === 1 ? '1 beat' : `${shown.length} beats`}</button>
            <button type="button" className="btn btn-line" onClick={clear}>Clear</button>
          </div>
        </div>
      </Sheet>
    </section>
  );
}
