import React, { useEffect, useId, useRef, useLayoutEffect } from 'react';
import { Play, Pause, Loader, Heart, Share2, X } from 'lucide-react';
import { onLinkClick } from '../lib/router';
import { coverSources } from '../lib/format';
import { toggleTrack, usePlayer, type Track } from '../lib/player';
import { favorites, toggleFavorite } from '../lib/store';

/** Internal link. A real <a href>, so opening in a new tab and copying the address work. */
export function A({ href, onClick, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        onClick?.(e);
        onLinkClick(e);
      }}
      {...rest}
    />
  );
}

export function Mark({ size = 26, className = '' }: { size?: number; className?: string }) {
  return (
    <svg width={(size * 20) / 28} height={size} viewBox="0 0 20 28" className={className} aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M10 0C2.9 0 0 2.6 0 9v10c0 6.400 2.900 9 10 9s10-2.600 10-9V9c0-6.400-2.900-9-10-9Zm3.700 7L5.500 18.500V9.200C5.500 6.300 6.700 5.200 10 5.200c1.700 0 2.900.500 3.700 1.800ZM6.300 21l8.200-11.500v9.300c0 2.900-1.200 4-4.500 4-1.700 0-2.900-.500-3.700-1.800Z"
      />
    </svg>
  );
}

export function Cover({ url, title, className = '', sizes = '64px', eager = false, style }: { url: string; title?: string; className?: string; sizes?: string; eager?: boolean; style?: React.CSSProperties }) {
  const { src, srcSet } = coverSources(url);
  return (
    <img
      src={src}
      srcSet={srcSet}
      sizes={srcSet ? sizes : undefined}
      alt={title ? `Cover artwork for ${title}` : ''}
      width={600}
      height={600}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      style={style}
      className={`aspect-square object-cover bg-raised rounded-theme ${className}`}
    />
  );
}

/** Four bars that move while something plays. Decoration only. */
export function Equalizer({ on, className = '' }: { on: boolean; className?: string }) {
  return <span className={`eq flex-none ${className}`} data-on={on} aria-hidden="true"><i /><i /><i /><i /></span>;
}

export function PlayButton({ track, queue, size = 'md', className = '' }: { track: Track; queue?: Track[]; size?: 'md' | 'cover' | 'lg'; className?: string }) {
  const active = usePlayer((s) => s.track?.id === track.id);
  const playing = usePlayer((s) => s.playing && s.track?.id === track.id);
  const buffering = usePlayer((s) => s.buffering && s.track?.id === track.id);
  const px = size === 'lg' ? 26 : size === 'cover' ? 22 : 17;
  return (
    <button
      type="button"
      onClick={() => toggleTrack(track, queue)}
      aria-label={`${playing ? 'Pause' : 'Play'} ${track.title}`}
      data-on={playing}
      className={`play inline-grid place-items-center flex-none rounded-full ${size === 'lg' ? 'w-16 h-16' : size === 'cover' ? 'w-14 h-14 sm:w-16 sm:h-16' : 'w-11 h-11'} ${
        active || size === 'lg' ? 'bg-accent text-on-accent' : size === 'cover' ? 'bg-bg/80 text-ink hover:bg-accent hover:text-on-accent' : 'border border-control text-ink hover:border-accent hover:bg-accent hover:text-on-accent'
      } ${className}`}
    >
      {buffering ? <Loader size={px} className="spin" /> : playing ? <Pause size={px} fill="currentColor" strokeWidth={0} /> : <Play size={px} fill="currentColor" strokeWidth={0} className="ml-[2px]" />}
    </button>
  );
}

export function FavoriteButton({ id, title, className = '' }: { id: string; title: string; className?: string }) {
  const on = favorites.use().includes(id);
  return (
    <button type="button" className={`icon-btn ${className}`} aria-pressed={on} aria-label={`Favorite ${title}`} onClick={() => toggleFavorite(id)}>
      <Heart key={String(on)} size={19} fill={on ? 'currentColor' : 'none'} strokeWidth={1.75} className={on ? 'text-accent-2 animate-[pop_.35s_var(--ease)]' : ''} />
    </button>
  );
}

/** Uses the phone's share sheet when there is one, otherwise copies the address. */
export function ShareButton({ path, title, label, className = '' }: { path: string; title: string; label?: string; className?: string }) {
  const [copied, setCopied] = React.useState(false);
  const share = async () => {
    const url = window.location.origin + path;
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: `${title} by prod.dil0`, url }).catch(() => undefined);
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Copy this link', url);
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  };
  return (
    <button type="button" onClick={share} className={`${label ? 'btn btn-line' : 'icon-btn'} ${className}`} aria-label={label ? undefined : `Copy link to ${title}`}>
      <Share2 size={18} strokeWidth={1.75} />
      {label && <span>{copied ? 'Link copied' : label}</span>}
      <span role="status" className="visually-hidden">{copied ? 'Link copied' : ''}</span>
    </button>
  );
}

/**
 * Modal on top of the native <dialog>: focus stays inside, Escape closes, the page behind is inert.
 */
export function Sheet({ open, onClose, title, children, side = 'right', wide = false, player = false }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; side?: 'right' | 'full'; wide?: boolean; player?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // A layout effect, so focus is back on the opener in the same step that removes the dialog.
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement as HTMLElement | null;
    if (open && !d.open) {
      d.showModal();
      document.documentElement.style.overflow = 'hidden';
    }
    return () => {
      if (d.open) d.close();
      document.documentElement.style.overflow = '';
      // React removes the dialog before the browser can hand focus back, so do it here.
      if (open && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={heading}
      data-player={player || undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={`absolute inset-y-0 right-0 flex flex-col bg-surface overflow-hidden ${
          side === 'full' ? 'left-0 animate-[fade_.2s]' : `w-full ${wide ? 'max-w-[720px]' : 'max-w-[540px]'} border-l border-line animate-[slide-in_.42s_var(--ease)]`
        }`}
      >
        <div className="flex items-center justify-between gap-4 h-16 px-5 sm:px-8 border-b border-line flex-none pt-[env(safe-area-inset-top)] box-content">
          <h2 id={heading} className="title text-[1.0625rem] truncate">{title}</h2>
          <button type="button" className="icon-btn -mr-2.5" onClick={onClose} aria-label="Close">
            <X size={22} strokeWidth={1.75} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-8 py-7 pb-[calc(2.5rem+env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </dialog>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactElement<Record<string, unknown>> }) {
  const id = useId();
  const described = [hint && `${id}-h`, error && `${id}-e`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id} className="field-label">{label}</label>
      {React.cloneElement(children, { id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined })}
      {hint && <p id={`${id}-h`} className="mt-1.5 text-sm text-muted">{hint}</p>}
      {error && <p id={`${id}-e`} role="alert" className="mt-1.5 text-sm text-danger">{error}</p>}
    </div>
  );
}
