import { useSyncExternalStore } from 'react';

/**
 * The one place that knows what is playing. There is a single <audio> element, created on first
 * use and never re-created, so no UI update, route change or checkout can restart or duplicate it.
 */
export interface Track {
  id: string;
  title: string;
  subtitle: string;
  cover: string;
  src: string;
  duration: number;
  waveform: number[];
  /** Page of the beat. Empty for private vault tracks. */
  href: string;
  onListen?: () => void;
}

interface PlayerState {
  track: Track | null;
  queue: Track[];
  playing: boolean;
  buffering: boolean;
  error: string | null;
  time: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  expanded: boolean;
  shortcuts: boolean;
  canSetVolume: boolean;
}

const PREFS = 'dil0.player';
const prefs = ((): Partial<PlayerState> => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) || '{}');
  } catch {
    return {};
  }
})();

let state: PlayerState = {
  track: null,
  queue: [],
  playing: false,
  buffering: false,
  error: null,
  time: 0,
  duration: 0,
  volume: typeof prefs.volume === 'number' ? Math.min(1, Math.max(0, prefs.volume)) : 0.85,
  muted: false,
  shuffle: Boolean(prefs.shuffle),
  repeat: prefs.repeat === 'all' || prefs.repeat === 'one' ? prefs.repeat : 'off',
  expanded: false,
  shortcuts: prefs.shortcuts !== false,
  canSetVolume: true,
};

const listeners = new Set<() => void>();
function set(patch: Partial<PlayerState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
function savePrefs(): void {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ volume: state.volume, shuffle: state.shuffle, repeat: state.repeat, shortcuts: state.shortcuts }));
  } catch {
    /* storage can be blocked; preferences are optional */
  }
}

export const getPlayer = () => state;

/** Select primitives or stable references only: a component re-renders when its selected value changes. */
export function usePlayer<T>(select: (s: PlayerState) => T): T {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => select(state),
    () => select(state),
  );
}

let audio: HTMLAudioElement | null = null;
/** Play order as track ids. Equal to the queue unless shuffle is on. */
let order: string[] = [];
let listened = false;

function reorder(): void {
  const ids = state.queue.map((t) => t.id);
  if (state.shuffle) {
    const current = state.track?.id;
    const rest = ids.filter((id) => id !== current);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    order = current ? [current, ...rest] : rest;
  } else order = ids;
}

function el(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = state.volume;
  // iOS ignores volume changes from scripts. The slider is hidden there instead of doing nothing.
  const probe = new Audio();
  probe.volume = 0.5;
  if (probe.volume !== 0.5) set({ canSetVolume: false });

  audio.addEventListener('play', () => set({ playing: true, error: null }));
  audio.addEventListener('pause', () => set({ playing: false }));
  audio.addEventListener('waiting', () => set({ buffering: true }));
  audio.addEventListener('playing', () => set({ buffering: false }));
  audio.addEventListener('canplay', () => set({ buffering: false }));
  audio.addEventListener('durationchange', () => {
    if (audio && Number.isFinite(audio.duration)) set({ duration: audio.duration });
    updatePosition();
  });
  audio.addEventListener('timeupdate', () => {
    if (!audio) return;
    set({ time: audio.currentTime });
    if (!listened && audio.currentTime > 5) {
      listened = true;
      state.track?.onListen?.();
    }
  });
  audio.addEventListener('seeked', updatePosition);
  audio.addEventListener('ended', () => {
    if (state.repeat === 'one') {
      seek(0);
      void audio?.play();
    } else step(1, true);
  });
  audio.addEventListener('error', () => {
    if (!audio?.getAttribute('src')) return;
    set({ playing: false, buffering: false, error: 'This preview could not be loaded.' });
  });

  if ('mediaSession' in navigator) {
    const handle = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        /* older browsers do not know every action */
      }
    };
    handle('play', () => void toggle(true));
    handle('pause', () => void toggle(false));
    handle('nexttrack', () => next());
    handle('previoustrack', () => previous());
    handle('seekto', (d) => d.seekTime !== undefined && seek(d.seekTime));
    handle('seekbackward', (d) => seek(state.time - (d.seekOffset || 10)));
    handle('seekforward', (d) => seek(state.time + (d.seekOffset || 10)));
  }
  return audio;
}

function updatePosition(): void {
  if (!audio || !('mediaSession' in navigator) || !Number.isFinite(audio.duration) || !audio.duration) return;
  try {
    navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 });
  } catch {
    /* not supported everywhere */
  }
}

export function getAudioElement(): HTMLAudioElement {
  return el();
}

export async function play(track: Track, queue?: Track[]): Promise<void> {
  const a = el();
  if (queue) {
    set({ queue });
  } else if (!state.queue.some((t) => t.id === track.id)) {
    set({ queue: [...state.queue, track] });
  }
  if (state.track?.id !== track.id || state.track.src !== track.src || state.error) {
    listened = false;
    set({ track, time: 0, duration: track.duration || 0, error: null, buffering: true });
    a.src = track.src;
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: 'prod.dil0',
        album: track.subtitle,
        artwork: track.cover ? [{ src: new URL(track.cover, window.location.origin).href, sizes: '1200x1200' }] : [],
      });
    }
    if (!order.includes(track.id) || queue) reorder();
  } else if (queue) reorder();
  try {
    await a.play();
  } catch (err) {
    // AbortError means another track was chosen while this one was loading.
    if ((err as Error).name === 'NotAllowedError') set({ playing: false, buffering: false });
  }
}

export async function toggle(force?: boolean): Promise<void> {
  if (!state.track) return;
  const shouldPlay = force ?? !state.playing;
  if (!shouldPlay) return el().pause();
  if (state.error) return play(state.track);
  await el().play().catch(() => undefined);
}

export function toggleTrack(track: Track, queue?: Track[]): void {
  if (state.track?.id === track.id && !state.error) void toggle();
  else void play(track, queue);
}

/** Starts a track at a point of its waveform (0 to 1). */
export function playAt(track: Track, ratio: number, queue?: Track[]): void {
  if (state.track?.id === track.id && !state.error) {
    seek(ratio * state.duration);
    void toggle(true);
    return;
  }
  const a = el();
  void play(track, queue);
  const jump = () => {
    a.removeEventListener('loadedmetadata', jump);
    if (state.track?.id === track.id) seek(ratio * a.duration);
  };
  a.addEventListener('loadedmetadata', jump);
}

export function seek(seconds: number): void {
  const a = el();
  const limit = Number.isFinite(a.duration) && a.duration ? a.duration : state.duration;
  const to = Math.max(0, Math.min(limit || 0, seconds));
  a.currentTime = to;
  set({ time: to });
}

function step(direction: 1 | -1, automatic = false): void {
  if (!state.track || !order.length) return;
  let at = order.indexOf(state.track.id) + direction;
  if (at >= order.length) {
    if (automatic && state.repeat === 'off') return;
    at = 0;
  }
  if (at < 0) at = order.length - 1;
  const target = state.queue.find((t) => t.id === order[at]);
  if (!target) return;
  if (target.id === state.track.id) {
    seek(0);
    void toggle(true);
  } else void play(target);
}

export const next = () => step(1);
export function previous(): void {
  if (state.time > 3) seek(0);
  else step(-1);
}

export function setVolume(volume: number): void {
  const v = Math.max(0, Math.min(1, volume));
  el().volume = v;
  el().muted = false;
  set({ volume: v, muted: false });
  savePrefs();
}
export function toggleMute(): void {
  el().muted = !state.muted;
  set({ muted: !state.muted });
}
export function toggleShuffle(): void {
  set({ shuffle: !state.shuffle });
  reorder();
  savePrefs();
}
export function cycleRepeat(): void {
  set({ repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' });
  savePrefs();
}
export const setExpanded = (expanded: boolean) => set({ expanded });
export function setShortcuts(on: boolean): void {
  set({ shortcuts: on });
  savePrefs();
}
export function removeFromQueue(id: string): void {
  if (state.track?.id === id) return;
  set({ queue: state.queue.filter((t) => t.id !== id) });
  order = order.filter((x) => x !== id);
}
export function addToQueue(track: Track): void {
  if (state.queue.some((t) => t.id === track.id)) return;
  set({ queue: [...state.queue, track] });
  order.push(track.id);
}
/** Upcoming tracks in the order they will really play. */
export function upcoming(): Track[] {
  const at = state.track ? order.indexOf(state.track.id) : -1;
  return order.slice(at + 1).map((id) => state.queue.find((t) => t.id === id)).filter((t): t is Track => Boolean(t));
}

window.addEventListener('keydown', (e) => {
  if (!state.shortcuts || !state.track || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement;
  if (target.closest('input, textarea, select, [contenteditable], [role="slider"]')) return;
  // Space must keep activating whatever button has focus.
  if (e.code === 'Space' && target.closest('button, a, summary, [role="button"]')) return;
  if (document.querySelector('dialog[open]:not([data-player])')) return;
  const actions: Record<string, () => void> = {
    Space: () => void toggle(),
    ArrowRight: () => (e.shiftKey ? next() : seek(state.time + 5)),
    ArrowLeft: () => (e.shiftKey ? previous() : seek(state.time - 5)),
    KeyM: toggleMute,
  };
  const action = actions[e.code];
  if (action) {
    e.preventDefault();
    action();
  }
});
