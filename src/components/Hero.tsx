import { useEffect, useRef, useState } from 'react';
import type { Beat } from '../types';
import { toTrack, useStore } from '../lib/store';
import { usePlayer } from '../lib/player';
import { openLicense } from '../lib/checkout';
import { prefersReducedMotion } from '../lib/theme';
import { clock, coverSources, money } from '../lib/format';
import { A, Cover, PlayButton } from './ui';
import { Waveform } from './Waveform';

/**
 * The live sculpture is for desktops with a mouse and a capable GPU. Everyone else sees the
 * still image, which is rendered from the same scene, so nothing is missing from the page.
 */
function canRunLive(): boolean {
  const nav = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };
  return (
    window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)').matches &&
    !prefersReducedMotion() &&
    !nav.connection?.saveData &&
    (nav.hardwareConcurrency || 4) >= 4 &&
    (nav.deviceMemory || 8) >= 4
  );
}

/** False when the browser would draw 3D on the processor. That works, but every click would feel slow. */
function hasGraphicsChip(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

function Emblem({ accent, second, live }: { accent: string; second: string; live: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!live || !canRunLive()) return;
    let stop: (() => void) | undefined;
    let cancelled = false;

    const start = async () => {
      const node = canvas.current;
      if (cancelled || !node || !hasGraphicsChip()) return;
      try {
        const [{ createEmblem }, { connectAnalyser, readBands }] = await Promise.all([import('../hero/emblem'), import('../hero/analyser')]);
        if (cancelled) return;
        const emblem = createEmblem(node, { accent, second, background: null, readBands });
        const box = node.parentElement!;
        const resize = () => emblem.resize(box.clientWidth, box.clientHeight);
        resize();
        const sizes = new ResizeObserver(resize);
        sizes.observe(box);

        let visible = true;
        let raf = 0;
        let last = performance.now();
        let slow = 0;
        const loop = (now: number) => {
          raf = 0;
          if (!visible || document.hidden) return;
          const delta = (now - last) / 1000;
          last = now;
          emblem.frame(now / 1000, delta);
          // A GPU that cannot keep up gets the still image back instead of a stuttering page.
          slow = delta > 0.045 && delta < 0.5 ? slow + 1 : Math.max(0, slow - 0.5);
          if (slow > 40) {
            setReady(false);
            stop?.();
            return;
          }
          raf = requestAnimationFrame(loop);
        };
        const wake = () => {
          if (!raf && visible && !document.hidden) {
            last = performance.now();
            raf = requestAnimationFrame(loop);
          }
        };
        const seen = new IntersectionObserver(([e]) => {
          visible = e.isIntersecting;
          wake();
        });
        seen.observe(box);
        const move = (e: PointerEvent) => emblem.point((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
        const lost = (e: Event) => {
          e.preventDefault();
          setReady(false);
          stop?.();
        };
        window.addEventListener('pointermove', move, { passive: true });
        document.addEventListener('visibilitychange', wake);
        node.addEventListener('webglcontextlost', lost);
        connectWhenPlaying = connectAnalyser;
        wake();
        requestAnimationFrame(() => setReady(true));
        stop = () => {
          cancelAnimationFrame(raf);
          raf = 0;
          visible = false;
          sizes.disconnect();
          seen.disconnect();
          window.removeEventListener('pointermove', move);
          document.removeEventListener('visibilitychange', wake);
          node.removeEventListener('webglcontextlost', lost);
          connectWhenPlaying = null;
          emblem.dispose();
          stop = undefined;
        };
      } catch {
        setReady(false); // No WebGL: the still image stays.
      }
    };

    // Waits until the page has loaded and the browser is idle, so three.js never competes with the first paint.
    let idle = 0;
    const schedule = () => {
      idle = 'requestIdleCallback' in window ? window.requestIdleCallback(() => void start(), { timeout: 2500 }) : (setTimeout(() => void start(), 600) as unknown as number);
    };
    if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', schedule);
      if ('cancelIdleCallback' in window) window.cancelIdleCallback(idle);
      else clearTimeout(idle);
      stop?.();
    };
  }, [live, accent, second]);

  // The analyser may only start after a user gesture. Pressing play is one.
  const playing = usePlayer((s) => s.playing);
  useEffect(() => {
    if (playing && ready) connectWhenPlaying?.();
  }, [playing, ready]);

  return (
    <div className="absolute inset-0" aria-hidden="true">
      <img
        src="/art/emblem-1200.webp"
        srcSet="/art/emblem-600.webp 760w, /art/emblem-1200.webp 1400w"
        sizes="(min-width:1024px) 58vw, 90vw"
        alt=""
        width={1400}
        height={1500}
        fetchPriority="high"
        draggable={false}
        className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-500 ${ready ? 'opacity-0' : 'opacity-100'}`}
      />
      <canvas ref={canvas} className={`absolute inset-0 w-full h-full transition-opacity duration-500 ${ready ? 'opacity-100' : 'opacity-0'}`} />
    </div>
  );
}
let connectWhenPlaying: (() => void) | null = null;

function FeaturedBeat({ beat, queue }: { beat: Beat; queue: Beat[] }) {
  const { licenses } = useStore();
  const track = toTrack(beat);
  const tracks = queue.map(toTrack);
  const from = Math.min(...licenses.map((l) => l.price_usd));
  return (
    <section aria-label="Featured beat" className="relative border-y border-line bg-bg">
      <div className="wrap py-4 lg:py-5 grid items-center gap-x-5 lg:gap-x-8 gap-y-3 grid-cols-[auto_1fr_auto] lg:grid-cols-[auto_auto_minmax(0,16rem)_1fr_auto]">
        <PlayButton track={track} queue={tracks} size="lg" />
        <Cover url={beat.cover_url} title={beat.title} sizes="72px" eager className="hidden lg:block w-[72px]" />
        <div className="min-w-0">
          <A href={`/beat/${beat.slug}`} className="display block text-[length:var(--step-3)] truncate leading-[1.15] hover:text-accent">{beat.title}</A>
          <p className="num text-sm sm:text-[0.9375rem] text-muted truncate">{beat.bpm} BPM, {beat.musical_key}, {clock(beat.duration_sec)}</p>
        </div>
        <Waveform track={track} queue={tracks} bars={150} className="h-9 lg:h-12 col-span-3 lg:col-span-1 row-start-2 lg:row-start-1 lg:col-start-4" />
        {beat.purchasable ? (
          <button type="button" className="btn btn-line max-sm:btn-sm" onClick={() => openLicense(beat)}>
            <span className="max-sm:hidden">License from</span><span className="num">{money(from)}</span>
          </button>
        ) : (
          <A href={`/beat/${beat.slug}`} className="btn btn-line max-sm:btn-sm">Details</A>
        )}
      </div>
    </section>
  );
}

export function Hero() {
  const { site, beats } = useStore();
  const featured = beats.find((b) => b.featured) || beats[0];
  const image = site.hero_image_url;
  return (
    <div className="flex flex-col lg:min-h-[calc(100svh-var(--header)-1px)]">
      <section className="relative flex-1 flex flex-col overflow-hidden lg:min-h-[480px]">
        <div className={`absolute ${image ? 'inset-0 lg:left-[46%]' : '-inset-x-[6%] -top-[7%] h-[78%] sm:h-[86%] lg:h-auto lg:inset-y-[-4%] lg:left-[44%] lg:right-[-3%]'}`}>
          {image ? (
            <>
              <img {...coverSources(image)} sizes="(min-width:1024px) 54vw, 100vw" alt="" fetchPriority="high" className="w-full h-full object-cover" />
              <div className="absolute inset-0 bg-bg/70 lg:hidden" />
            </>
          ) : (
            <Emblem accent={site.accent_color} second={site.secondary_accent_color} live={site.show_hero_3d !== 'false' && site.motion_style !== 'minimal'} />
          )}
        </div>
        <div className="wrap relative mt-auto pb-7 lg:pb-12 pt-[min(37svh,86vw)] lg:pt-10 pointer-events-none">
          <h1 className="display text-[length:var(--step-hero)] lg:max-w-[11ch] [&>span]:block leading-[0.94]">
            {splitSentences(site.hero_headline).map((line) => <span key={line}>{line}</span>)}
          </h1>
          <p className="mt-4 lg:mt-7 max-w-[46ch] text-[1.0625rem] lg:text-lg text-ink/85 text-pretty">{site.hero_subheadline}</p>
          <div className="mt-5 lg:mt-8 flex flex-wrap items-center gap-x-7 gap-y-2 pointer-events-auto">
            <A href="/#beats" className="btn btn-primary">{site.hero_primary_cta}</A>
            <A href="/licenses" className="btn btn-quiet">{site.hero_secondary_cta}</A>
          </div>
        </div>
      </section>
      {featured && <FeaturedBeat beat={featured} queue={beats} />}
    </div>
  );
}

/** "Heavy beats. Clear licenses." reads as two lines; a custom headline without sentences stays as typed. */
function splitSentences(text: string): string[] {
  return text.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) || [text];
}
