import { getAudioElement, getPlayer } from '../lib/player';

/**
 * Reads the spectrum of the playing preview for the hero sculpture. It is connected only on
 * desktops that show the sculpture. Phones keep the plain <audio> path, because iOS stops
 * background playback for audio that runs through the Web Audio API.
 */
let context: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;

export function connectAnalyser(): void {
  if (context) {
    if (context.state === 'suspended') void context.resume();
    return;
  }
  try {
    const ctx = new AudioContext();
    const source = ctx.createMediaElementSource(getAudioElement());
    source.connect(ctx.destination);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    source.connect(analyser);
    bins = new Uint8Array(analyser.frequencyBinCount);
    context = ctx;
    void ctx.resume();
    // Once connected, all sound runs through this context, so it must be awake whenever playback starts.
    getAudioElement().addEventListener('play', () => void ctx.resume());
  } catch {
    context = null;
  }
}

/** Fills `out` with band energies from bass to treble, 0 to 1. */
export function readBands(out: Float32Array): void {
  if (!analyser || !bins || !getPlayer().playing) {
    out.fill(0);
    return;
  }
  analyser.getByteFrequencyData(bins);
  let from = 1;
  for (let i = 0; i < out.length; i++) {
    const to = Math.max(from + 1, Math.round(1.6 * 1.62 ** (i + 1)));
    let sum = 0;
    for (let b = from; b < to && b < bins.length; b++) sum += bins[b];
    out[i] = Math.pow(sum / (to - from) / 255, 2.2);
    from = to;
  }
}

