import { ArrowRight, Disc3, FileCheck2, SlidersVertical } from 'lucide-react';
import type { Beat } from '../types';
import { toTrack, useStore } from '../lib/store';
import { usePlayer } from '../lib/player';
import { openLicense } from '../lib/checkout';
import { coverSources, money } from '../lib/format';
import { A, Cover, Equalizer, PlayButton } from './ui';

const step = (i: number) => ({ '--i': i }) as React.CSSProperties;

function Featured({ beats, queue }: { beats: Beat[]; queue: Beat[] }) {
  const { licenses } = useStore();
  const playingId = usePlayer((s) => (s.playing ? s.track?.id : null));
  const from = Math.min(...licenses.map((l) => l.price_usd));
  const tracks = queue.map(toTrack);
  return (
    <section aria-labelledby="rotation" className="enter card w-full lg:w-[400px] xl:w-[430px] bg-surface/90 p-2.5" style={step(6)}>
      <div className="flex items-center justify-between px-2.5 pt-1.5 pb-2.5">
        <h2 id="rotation" className="text-sm font-semibold">Featured rotation</h2>
        <Equalizer on={beats.some((b) => b.id === playingId)} />
      </div>
      <ul className="grid gap-1">
        {beats.map((b) => (
          <li key={b.id} className={`flex items-center gap-3 p-2 rounded-[10px] transition-colors ${playingId === b.id ? 'bg-raised' : 'hover:bg-raised'}`}>
            <Cover url={b.cover_url} sizes="52px" eager className="w-[52px] rounded-[8px]" />
            <div className="min-w-0 flex-1">
              <A href={`/beat/${b.slug}`} className="title block truncate text-[0.875rem] hover:text-accent">{b.title}</A>
              <p className="num text-[0.8125rem] text-muted truncate">{b.bpm} BPM · {b.musical_key}</p>
            </div>
            {b.purchasable && <button type="button" className="num text-sm text-accent h-11 px-1.5 hover:underline underline-offset-4 max-sm:hidden" onClick={() => openLicense(b)} aria-label={`License ${b.title}, from ${money(from)}`}>{money(from)}</button>}
            <PlayButton track={toTrack(b)} queue={tracks} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Small shortcuts at the edge of wide screens. */
function QuickRail() {
  const { site } = useStore();
  const items = [
    ['/#catalog', site.nav_catalog_label, Disc3],
    ['/#services', site.nav_services_label, SlidersVertical],
    ['/#licensing', 'Licensing', FileCheck2],
  ] as const;
  return (
    <nav aria-label="Jump to" className="hidden 2xl:flex fixed z-30 left-5 top-1/2 -translate-y-1/2 flex-col gap-1.5 rounded-full border border-line bg-surface p-1.5">
      {items.map(([href, label, Icon]) => (
        <A key={href} href={href} className="group relative icon-btn rounded-full!" aria-label={label}>
          <Icon size={19} strokeWidth={1.75} />
          <span aria-hidden="true" className="pointer-events-none absolute left-full ml-3 px-3 py-1.5 rounded-[8px] bg-raised text-ink text-sm whitespace-nowrap opacity-0 -translate-x-1.5 transition group-hover:opacity-100 group-hover:translate-x-0 group-focus-visible:opacity-100 group-focus-visible:translate-x-0">{label}</span>
        </A>
      ))}
    </nav>
  );
}

export function Hero() {
  const { site, beats } = useStore();
  const rotation = [...beats].sort((a, b) => Number(b.featured) - Number(a.featured)).slice(0, 3);
  const stats = [
    [site.hero_stat_1_title, site.hero_stat_1_sub],
    [site.hero_stat_2_title, site.hero_stat_2_sub],
    [site.hero_stat_3_title, site.hero_stat_3_sub],
  ].filter(([title]) => title);
  const words = site.hero_headline.trim().split(/\s+/);
  // Short headlines like "Futuristic Underground" get one word per line. Longer ones flow normally.
  const lines = words.length <= 3 ? words : null;
  return (
    <section className="relative overflow-hidden isolate border-b border-line">
      <div className="hero-drift absolute inset-0 -z-10" aria-hidden="true">
        <img {...coverSources(site.hero_image_url || '/photos/console-1200.webp')} sizes="(min-aspect-ratio: 16/9) 100vw, 178vh" alt="" fetchPriority="high" draggable={false} className="hero-photo" />
      </div>
      <div className="hero-shade -z-10" aria-hidden="true" />
      <div className="light light-a -z-10" aria-hidden="true" />
      <div className="light light-b -z-10 max-md:hidden" aria-hidden="true" />
      <QuickRail />
      <div className="wrap flex flex-col min-h-[calc(100svh-var(--header)-38px)] pt-[clamp(2.5rem,9svh,6.5rem)]">
        <p className="enter flex items-center gap-3.5 text-[0.9375rem] font-medium text-ink/90">
          <span className="h-px w-9 bg-accent max-[374px]:hidden" aria-hidden="true" />
          {site.hero_kicker}{beats.length > 0 && <><span aria-hidden="true" className="text-accent">·</span><span className="num whitespace-nowrap">{beats.length} {beats.length === 1 ? 'track' : 'tracks'}</span></>}
        </p>
        <h1 aria-label={site.hero_headline} className={`display mt-5 ${lines ? 'uppercase text-[length:var(--step-hero)] leading-none [font-weight:var(--hero-weight)]!' : 'text-[length:calc(var(--step-hero)*.66)] max-w-[18ch]'}`}>
          {(lines || [site.hero_headline]).map((line, i) => <span key={line} className="line" aria-hidden="true"><span style={step(i + 1)}>{line}</span></span>)}
        </h1>
        <div className="mt-6 lg:mt-8 flex flex-col lg:flex-row lg:items-end justify-between gap-x-12 gap-y-9">
          <div className="max-w-[34rem] lg:pb-3">
            <p className="enter text-[1.0625rem] lg:text-[1.1875rem] leading-relaxed text-ink/90 text-pretty" style={step(4)}>{site.hero_subheadline}</p>
            <div className="enter mt-7 flex flex-wrap gap-3" style={step(5)}>
              <A href="/#catalog" className="btn btn-primary min-h-[52px] px-6 max-sm:flex-1 whitespace-nowrap">{site.hero_primary_cta}<ArrowRight size={18} /></A>
              <A href="/services" className="btn btn-line min-h-[52px] px-6 max-sm:flex-1 whitespace-nowrap">{site.hero_secondary_cta}</A>
            </div>
          </div>
          {rotation.length > 0 && <Featured beats={rotation} queue={beats} />}
        </div>
        {stats.length > 0 && (
          <dl className="mt-auto pt-10 pb-7 grid grid-cols-1 sm:grid-cols-3 gap-x-8 gap-y-3">
            {stats.map(([title, sub]) => (
              <div key={title} className="border-t border-ink/20 pt-3 flex flex-wrap gap-x-2 sm:block">
                <dt className="font-semibold text-[0.9375rem]">{title}</dt>
                <dd className="text-sm text-ink/75">{sub}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
