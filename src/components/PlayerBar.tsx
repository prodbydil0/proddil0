import { useEffect, useRef } from 'react';
import { AudioLines, ChevronDown, ChevronUp, Loader, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react';
import { cycleRepeat, next, play, previous, removeFromQueue, setExpanded, setShortcuts, setVolume, toggle, toggleMute, toggleShuffle, upcoming, usePlayer } from '../lib/player';
import { clock } from '../lib/format';
import { cart, useStore } from '../lib/store';
import { buyNow, openLicense } from '../lib/checkout';
import { A, Cover, Equalizer, FavoriteButton, ShareButton, Sheet } from './ui';
import { CartButton, openTrack } from './Catalog';
import { Waveform } from './Waveform';

function Time({ kind }: { kind: 'elapsed' | 'remaining' }) {
  // Rounded so the text updates once a second, not on every audio tick.
  const value = usePlayer((s) => (kind === 'elapsed' ? Math.floor(s.time) : Math.max(0, Math.ceil(s.duration - s.time))));
  return <span className="num text-sm text-muted w-11 text-center">{kind === 'remaining' ? '-' : ''}{clock(value)}</span>;
}

function Transport({ large = false }: { large?: boolean }) {
  const playing = usePlayer((s) => s.playing);
  const buffering = usePlayer((s) => s.buffering);
  const many = usePlayer((s) => s.queue.length > 1);
  const px = large ? 30 : 20;
  return (
    <div className={`flex items-center ${large ? 'gap-5' : 'gap-1'}`}>
      <button type="button" className={`icon-btn text-ink ${large ? '' : 'hidden sm:inline-grid'}`} onClick={previous} aria-label="Previous track">
        <SkipBack size={large ? 26 : 19} fill="currentColor" strokeWidth={1.5} />
      </button>
      <button type="button" onClick={() => void toggle()} aria-label={playing ? 'Pause' : 'Play'} data-on={playing} className={`play grid place-items-center rounded-full bg-accent text-on-accent ${large ? 'w-[76px] h-[76px]' : 'w-12 h-12'}`}>
        {buffering ? <Loader size={px} className="spin" /> : playing ? <Pause size={px} fill="currentColor" strokeWidth={0} /> : <Play size={px} fill="currentColor" strokeWidth={0} className="ml-0.5" />}
      </button>
      <button type="button" className="icon-btn text-ink" onClick={next} disabled={!many} aria-label="Next track">
        <SkipForward size={large ? 26 : 19} fill="currentColor" strokeWidth={1.5} />
      </button>
    </div>
  );
}

function Modes() {
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  return (
    <>
      <button type="button" className="icon-btn" aria-pressed={shuffle} aria-label="Shuffle" onClick={toggleShuffle}><Shuffle size={18} strokeWidth={1.75} /></button>
      <button type="button" className="icon-btn" data-on={repeat !== 'off'} aria-label={`Repeat: ${repeat === 'off' ? 'off' : repeat === 'all' ? 'all tracks' : 'this track'}`} onClick={cycleRepeat}>
        {repeat === 'one' ? <Repeat1 size={18} strokeWidth={1.75} /> : <Repeat size={18} strokeWidth={1.75} />}
      </button>
    </>
  );
}

function Volume() {
  const volume = usePlayer((s) => (s.muted ? 0 : s.volume));
  const muted = usePlayer((s) => s.muted || s.volume === 0);
  const available = usePlayer((s) => s.canSetVolume);
  if (!available) return null;
  return (
    <div className="flex items-center">
      <button type="button" className="icon-btn" aria-pressed={muted} aria-label="Mute" onClick={toggleMute}>{muted ? <VolumeX size={19} strokeWidth={1.75} /> : <Volume2 size={19} strokeWidth={1.75} />}</button>
      <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label="Volume" className="range w-24" style={{ '--fill': `${volume * 100}%` } as React.CSSProperties} />
    </div>
  );
}

function LicenseButton({ className = '' }: { className?: string }) {
  const { beats, licenses } = useStore();
  const id = usePlayer((s) => s.track?.id);
  const beat = beats.find((b) => b.id === id);
  const inCart = cart.use().some((c) => c.beatId === id);
  if (!beat?.purchasable) return null;
  const from = Math.min(...licenses.map((l) => l.price_usd));
  return (
    <button type="button" className={`btn btn-line ${className}`} onClick={() => { setExpanded(false); openLicense(beat); }}>
      {inCart ? 'In cart' : <>License <span className="num">${from.toFixed(2)}</span></>}
    </button>
  );
}

/** License buttons for the beat that is playing. */
function QuickBuy() {
  const { beats, site } = useStore();
  const id = usePlayer((s) => s.track?.id);
  const beat = beats.find((b) => b.id === id);
  if (!beat) return null;
  return (
    <div className="hidden md:flex items-center gap-2">
      <button type="button" className="icon-btn" aria-label={`Waveform and details of ${beat.title}`} aria-haspopup="dialog" onClick={() => openTrack(beat.slug)}><AudioLines size={19} strokeWidth={1.75} /></button>
      {beat.purchasable && !beat.is_reserved && <button type="button" className="btn btn-rose btn-sm max-xl:hidden" onClick={() => buyNow(beat, 'exclusive_lease')}>{site.exclusive_button_prefix}</button>}
      <CartButton beat={beat} compact className="btn-sm" />
    </div>
  );
}

function NowPlaying() {
  const open = usePlayer((s) => s.expanded);
  const track = usePlayer((s) => s.track);
  const shortcuts = usePlayer((s) => s.shortcuts);
  usePlayer((s) => s.queue);
  usePlayer((s) => s.shuffle);
  if (!track) return null;
  const queue = upcoming();
  return (
    <Sheet open={open} onClose={() => setExpanded(false)} title="Now playing" side="full" player>
      <div className="mx-auto max-w-[1280px] grid gap-8 lg:gap-16 lg:grid-cols-[minmax(0,440px)_1fr] items-start">
        <Cover url={track.cover} title={track.title} sizes="(min-width:1024px) 440px, 90vw" eager className="w-full max-w-[min(440px,44vh)] mx-auto lg:max-w-none" />
        <div className="min-w-0">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h3 className="display text-[length:var(--step-1)] break-words">
                {track.href ? <A href={track.href} onClick={() => setExpanded(false)} className="hover:text-accent">{track.title}</A> : track.title}
              </h3>
              <p className="mt-3 text-muted num">{track.subtitle}</p>
            </div>
            {track.href && (
              <div className="flex flex-none">
                <FavoriteButton id={track.id} title={track.title} />
                <ShareButton path={track.href} title={track.title} />
              </div>
            )}
          </div>
          <Waveform track={track} bars={160} className="h-24 mt-8" />
          <div className="flex justify-between mt-2 -mx-1"><Time kind="elapsed" /><Time kind="remaining" /></div>
          <div className="flex flex-wrap items-center justify-center sm:justify-between gap-x-6 gap-y-4 mt-6">
            <Transport large />
            <div className="flex items-center"><Modes /><span className="hidden sm:block"><Volume /></span></div>
            {track.href && <LicenseButton className="w-full sm:w-auto" />}
          </div>
          <section className="mt-12">
            <h4 className="font-semibold">Up next</h4>
            {queue.length === 0 && <p className="mt-3 text-muted">Nothing else is queued.</p>}
            <ul className="mt-2">
              {queue.map((t) => (
                <li key={t.id} className="flex items-center gap-4 border-b border-line">
                  <button type="button" className="flex flex-1 items-center gap-4 min-w-0 py-2.5 text-left hover:text-accent" onClick={() => void play(t)} aria-label={`Play ${t.title}`}>
                    <Cover url={t.cover} className="w-12 h-12" sizes="48px" />
                    <span className="truncate font-medium">{t.title}</span>
                    <span className="num ml-auto text-sm text-muted">{clock(t.duration)}</span>
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Remove ${t.title} from the queue`} onClick={() => removeFromQueue(t.id)}><X size={18} strokeWidth={1.75} /></button>
                </li>
              ))}
            </ul>
          </section>
          <div className="mt-10 hidden lg:block text-sm text-muted">
            <label className="inline-flex items-center gap-3 text-ink">
              <input type="checkbox" checked={shortcuts} onChange={(e) => setShortcuts(e.target.checked)} className="w-5 h-5 accent-[var(--accent)]" />
              Keyboard shortcuts
            </label>
            <p className="mt-2">Space plays and pauses. Arrows seek 5 seconds, with Shift they change track. M mutes.</p>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

const Playing = () => <Equalizer on={usePlayer((s) => s.playing)} className="max-sm:hidden" />;

export function PlayerBar() {
  const track = usePlayer((s) => s.track);
  const error = usePlayer((s) => s.error);
  const ref = useRef<HTMLElement>(null);

  // The page reserves exactly the bar's height, so the bar never covers content.
  useEffect(() => {
    const bar = ref.current;
    const root = document.documentElement;
    if (!bar) return;
    const observer = new ResizeObserver(() => root.style.setProperty('--player', `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.setProperty('--player', '0px');
    };
  }, [Boolean(track)]);

  if (!track) return null;
  return (
    <>
      <section ref={ref} aria-label="Player" className="no-print fixed inset-x-0 bottom-0 z-50 bg-surface border-t border-line pb-[env(safe-area-inset-bottom)] animate-[rise_.45s_var(--ease)]">
        <div className="lg:hidden px-0"><Waveform track={track} bars={110} className="h-5 opacity-90" /></div>
        <div className="wrap flex items-center gap-3 lg:gap-6 h-[68px] lg:h-[84px]">
          <div className="flex items-center gap-3 min-w-0 flex-1 lg:flex-none lg:w-[240px] xl:w-[300px]">
            <button type="button" onClick={() => setExpanded(true)} aria-label="Open now playing" className="relative flex-none group">
              <Cover url={track.cover} className="w-12 h-12 lg:w-14 lg:h-14 rounded-[10px]" sizes="56px" eager />
              <span className="absolute inset-0 rounded-[10px] grid place-items-center bg-black/60 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"><ChevronUp size={22} /></span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                {track.href ? <A href={track.href} className="title block text-[0.9375rem] truncate hover:text-accent">{track.title}</A> : <div className="title text-[0.9375rem] truncate">{track.title}</div>}
                <Playing />
              </div>
              <div className={`text-sm truncate num ${error ? 'text-danger' : 'text-muted'}`} role={error ? 'alert' : undefined}>{error || track.subtitle}</div>
            </div>
          </div>
          <Transport />
          <div className="hidden lg:flex flex-1 items-center gap-3 min-w-0">
            <Time kind="elapsed" />
            <Waveform track={track} bars={180} className="h-11" />
            <Time kind="remaining" />
          </div>
          <div className="hidden xl:flex items-center"><Modes /><Volume /></div>
          {track.href && <QuickBuy />}
          <button type="button" className="icon-btn hidden sm:inline-grid" onClick={() => setExpanded(true)} aria-label="Open queue and player"><ChevronDown size={20} className="rotate-180" strokeWidth={1.75} /></button>
        </div>
      </section>
      <NowPlaying />
    </>
  );
}
