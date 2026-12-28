import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, List, Search, SlidersHorizontal, X } from 'lucide-react';
import type { Beat } from '../types';
import { cart, favorites, toTrack, useStore } from '../lib/store';
import { replaceQuery, useLocation, navigate } from '../lib/router';
import { openLicense } from '../lib/checkout';
import { usePlayer, type Track } from '../lib/player';
import { clock, money } from '../lib/format';
import { A, Cover, FavoriteButton, PlayButton, ShareButton, Sheet } from './ui';
import { Waveform } from './Waveform';

const SORTS = { new: 'Newest', popular: 'Most played', az: 'Title, A to Z', slow: 'BPM, low to high', fast: 'BPM, high to low' } as const;
type Sort = keyof typeof SORTS;

function BuyButton({ beat, from, className = '' }: { beat: Beat; from: number; className?: string }) {
  const inCart = cart.use().some((c) => c.beatId === beat.id);
  if (!beat.purchasable) {
    return <A href={`/beat/${beat.slug}`} className={`btn btn-sm text-muted border-line ${className}`}>{beat.is_demo_track ? 'Demo' : 'Details'}</A>;
  }
  return (
    <button type="button" className={`btn btn-sm btn-line ${className}`} onClick={() => openLicense(beat)} aria-label={`License ${beat.title}, from ${money(from)}`}>
      {beat.is_reserved ? 'On hold' : inCart ? 'In cart' : <span className="num">{money(from)}</span>}
    </button>
  );
}

/** Keeps the cover in place while the beat page opens around it, in browsers that support it. */
function openBeat(e: React.MouseEvent<HTMLAnchorElement>, slug: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const cover = e.currentTarget.closest('[data-beat]')?.querySelector<HTMLElement>('img');
  if (cover) cover.style.viewTransitionName = 'cover';
  navigate(`/beat/${slug}`, { transition: true });
}

function Row({ beat, track, queue, from }: { beat: Beat; track: Track; queue: Track[]; from: number }) {
  const active = usePlayer((s) => s.track?.id === beat.id);
  return (
    <li
      data-beat={beat.slug}
      className={`grid items-center gap-x-4 lg:gap-x-6 py-3.5 border-b border-line transition-colors grid-cols-[auto_minmax(0,1fr)_auto] md:grid-cols-[auto_minmax(0,1fr)_auto_auto] xl:grid-cols-[auto_minmax(0,1.1fr)_minmax(0,1fr)_auto_auto] ${active ? 'bg-surface' : 'hover:bg-surface'}`}
    >
      <div className="relative flex-none lg:flex lg:items-center lg:gap-6 lg:pl-1">
        <PlayButton track={track} queue={queue} className="max-lg:absolute max-lg:inset-0 max-lg:m-auto max-lg:z-[1]" />
        <Cover url={beat.cover_url} sizes="80px" className="w-[72px] lg:w-20" />
      </div>
      <div className="min-w-0">
        <h3 className="display text-[1.25rem] sm:text-[1.5rem] leading-[1.15] line-clamp-2 sm:truncate sm:block">
          <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} className={`hover:text-accent ${active ? 'text-accent' : ''}`}>{beat.title}</A>
        </h3>
        <p className="text-sm lg:text-[0.9375rem] text-muted truncate">{beat.genre}<span className="max-sm:hidden">, {beat.mood.replace(/\s*[·,]\s*/g, ', ').toLowerCase()}</span></p>
        <p className="num md:hidden text-sm text-ink/80 truncate">{beat.bpm} BPM, {beat.musical_key}</p>
      </div>
      <Waveform track={track} queue={queue} bars={90} className="hidden xl:block h-10" />
      <dl className="num hidden md:grid grid-cols-[4.75rem_5.5rem_3rem] text-[0.9375rem]">
        <div><dt className="visually-hidden">Tempo</dt><dd>{beat.bpm} <span className="text-muted text-sm">BPM</span></dd></div>
        <div><dt className="visually-hidden">Key</dt><dd className="truncate">{beat.musical_key}</dd></div>
        <div><dt className="visually-hidden">Length</dt><dd className="text-muted">{clock(beat.duration_sec)}</dd></div>
      </dl>
      <div className="flex items-center">
        <FavoriteButton id={beat.id} title={beat.title} className="max-sm:hidden" />
        <ShareButton path={`/beat/${beat.slug}`} title={beat.title} className="max-lg:hidden" />
        <BuyButton beat={beat} from={from} className="ml-1.5 lg:min-w-[6.5rem]" />
      </div>
    </li>
  );
}

function Card({ beat, track, queue, from }: { beat: Beat; track: Track; queue: Track[]; from: number }) {
  const active = usePlayer((s) => s.track?.id === beat.id);
  return (
    <li data-beat={beat.slug} className="min-w-0">
      <div className="relative group">
        <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} tabIndex={-1} aria-hidden="true">
          <Cover url={beat.cover_url} sizes="(min-width:1280px) 22vw, (min-width:768px) 30vw, 46vw" className="w-full" />
        </A>
        <PlayButton track={track} queue={queue} size="md" className="absolute left-3 bottom-3" />
        <FavoriteButton id={beat.id} title={beat.title} className="absolute right-2 top-2 bg-bg text-ink" />
      </div>
      <h3 className="display mt-3.5 text-[1.25rem] sm:text-[1.5rem] leading-[1.15] truncate">
        <A href={`/beat/${beat.slug}`} onClick={(e) => openBeat(e, beat.slug)} className={`hover:text-accent ${active ? 'text-accent' : ''}`}>{beat.title}</A>
      </h3>
      <p className="num text-sm text-muted truncate">{beat.bpm} BPM, {beat.musical_key}</p>
      <BuyButton beat={beat} from={from} className="mt-3" />
    </li>
  );
}

export function BeatList({ beats, view = 'list' }: { beats: Beat[]; view?: 'list' | 'grid' }) {
  const { licenses } = useStore();
  const from = Math.min(...licenses.map((l) => l.price_usd));
  const tracks = useMemo(() => beats.map(toTrack), [beats]);
  return view === 'list' ? (
    <ul className="border-t border-line">{beats.map((b, i) => <Row key={b.id} beat={b} track={tracks[i]} queue={tracks} from={from} />)}</ul>
  ) : (
    <ul className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-x-4 lg:gap-x-6 gap-y-10">{beats.map((b, i) => <Card key={b.id} beat={b} track={tracks[i]} queue={tracks} from={from} />)}</ul>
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
  const view = params.get('view') === 'grid' ? 'grid' : 'list';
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

  const active = [f.genre, f.key, f.mood, f.tag, f.min || f.max, f.fav].filter(Boolean).length;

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
    <section id="beats" aria-labelledby="beats-title" className="wrap pt-[calc(var(--section)*.6)] pb-[var(--section)] scroll-mt-[var(--header)]">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <h2 id="beats-title" className="display text-[length:var(--step-1)]">{site.catalog_headline}</h2>
        <div className="flex flex-1 basis-full sm:basis-auto items-center gap-2 sm:max-w-[640px]">
          <div className="relative flex-1">
            <Search size={19} strokeWidth={1.75} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
            <input ref={search} type="search" value={f.q} onChange={(e) => update({ q: e.target.value })} placeholder={site.catalog_search_placeholder} aria-label="Search beats" className="input pl-11" />
          </div>
          <button type="button" className="btn btn-line max-sm:px-3.5" onClick={() => setFiltersOpen(true)} aria-haspopup="dialog">
            <SlidersHorizontal size={18} strokeWidth={1.75} />
            <span className="max-sm:visually-hidden">Filter</span>
            {active > 0 && <span className="num" aria-label={`${active} active`}>{active}</span>}
          </button>
          <div role="group" aria-label="Layout" className="hidden sm:flex">
            <button type="button" className="icon-btn" aria-pressed={view === 'list'} aria-label="List" onClick={() => update({ view: '' })}><List size={21} strokeWidth={1.75} /></button>
            <button type="button" className="icon-btn" aria-pressed={view === 'grid'} aria-label="Grid" onClick={() => update({ view: 'grid' })}><LayoutGrid size={19} strokeWidth={1.75} /></button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 mt-8 mb-4">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <p role="status" className="num text-muted mr-2">{shown.length === 1 ? '1 beat' : `${shown.length} beats`}</p>
          {([['genre', f.genre], ['key', f.key], ['mood', f.mood], ['tag', f.tag]] as const).filter(([, v]) => v).map(([k, v]) => (
            <button key={k} type="button" className="btn btn-sm btn-line" onClick={() => update({ [k]: '' })} aria-label={`Remove filter ${v}`}>{v}<X size={15} /></button>
          ))}
          {(f.min || f.max) && <button type="button" className="btn btn-sm btn-line num" onClick={() => update({ min: '', max: '' })} aria-label="Remove tempo filter">{f.min || '0'} to {f.max || '260'} BPM<X size={15} /></button>}
          {f.fav && <button type="button" className="btn btn-sm btn-line" onClick={() => update({ fav: '' })} aria-label="Remove favorites filter">Favorites<X size={15} /></button>}
          {(active > 0 || f.q) && <button type="button" className="btn btn-quiet text-sm ml-1" onClick={clear}>Clear all</button>}
        </div>
        <label className="flex items-center gap-2 text-[0.9375rem]">
          <span className="text-muted">Sort</span>
          <select className="bg-bg text-ink h-11 pr-1" value={sort} onChange={(e) => update({ sort: e.target.value === 'new' ? '' : e.target.value })}>
            {Object.entries(SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>

      {shown.length ? (
        <BeatList beats={shown} view={view} />
      ) : (
        <div className="border-y border-line py-20 text-center">
          <p className="text-lg">{beats.length ? site.catalog_empty_text : 'No beats are published right now.'}</p>
          {beats.length > 0 && <button type="button" className="btn btn-line mt-5" onClick={clear}>Show all beats</button>}
        </div>
      )}

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filter beats">
        <div className="grid gap-6">
          <Select label="Genre" value={f.genre} options={pairs(options.genres)} onChange={(genre) => update({ genre })} />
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
