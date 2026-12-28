import { memo, useMemo } from 'react';
import { getPlayer, playAt, seek, usePlayer, type Track } from '../lib/player';
import { clock } from '../lib/format';

function buildPath(peaks: number[], bars: number): string {
  if (!peaks.length) return '';
  let d = '';
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i / bars) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / bars) * peaks.length));
    let max = 0;
    for (let k = from; k < to; k++) max = Math.max(max, peaks[k]);
    const h = Math.max(3, Math.min(100, max > 1 ? max : max * 100));
    d += `M${i * 3} ${(100 - h) / 2}h2v${h}h-2z`;
  }
  return d;
}

const Bars = memo(function Bars({ peaks, bars, className }: { peaks: number[]; bars: number; className: string }) {
  const d = useMemo(() => buildPath(peaks, bars), [peaks, bars]);
  return (
    <svg viewBox={`0 0 ${bars * 3 - 1} 100`} preserveAspectRatio="none" className={`absolute inset-0 w-full h-full ${className}`} aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
});

/** Drawn from the peaks measured in the uploaded preview. Click, drag or use the arrow keys to seek. */
export function Waveform({ track, queue, bars = 120, className = 'h-12' }: { track: Track; queue?: Track[]; bars?: number; className?: string }) {
  const active = usePlayer((s) => s.track?.id === track.id);
  const time = usePlayer((s) => (s.track?.id === track.id ? s.time : 0));
  const duration = usePlayer((s) => (s.track?.id === track.id ? s.duration : 0)) || track.duration;
  const ratio = active && duration ? Math.min(1, time / duration) : 0;

  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Position in ${track.title}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(active ? time : 0)}
      aria-valuetext={`${clock(active ? time : 0)} of ${clock(duration)}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // On touch screens a tap seeks, but a swipe must still scroll the page.
        if (e.pointerType !== 'touch') {
          e.currentTarget.setPointerCapture(e.pointerId);
          playAt(track, at(e), queue);
        }
      }}
      onClick={(e) => (e.nativeEvent as PointerEvent).pointerType === 'touch' && playAt(track, at(e as unknown as React.PointerEvent<HTMLDivElement>), queue)}
      onPointerMove={(e) => active && e.currentTarget.hasPointerCapture(e.pointerId) && seek(at(e) * duration)}
      onKeyDown={(e) => {
        const steps: Record<string, number> = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5, PageUp: 15, PageDown: -15 };
        if (e.key === 'Enter' || e.key === ' ') playAt(track, ratio, queue);
        else if (!active) return;
        else if (e.key === 'Home') seek(0);
        else if (e.key === 'End') seek(duration);
        else if (e.key in steps) seek(getPlayer().time + steps[e.key]);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className={`group/wave relative w-full cursor-pointer select-none touch-pan-y ${className}`}
    >
      <Bars peaks={track.waveform} bars={bars} className={active ? 'text-control' : 'text-control group-hover/wave:text-muted transition-colors'} />
      {active && (
        <div className="absolute inset-0" style={{ clipPath: `inset(0 ${(1 - ratio) * 100}% 0 0)` }}>
          <Bars peaks={track.waveform} bars={bars} className="text-accent" />
        </div>
      )}
    </div>
  );
}
