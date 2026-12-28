"""Renders the six demonstration previews in server/seed-audio.

These are original, code-generated sketches so a new install has something to play.
They are not releases by prod.dil0 and the server refuses to sell them in production.

Usage: python scripts/render-demo-audio.py   (needs numpy, scipy and ffmpeg)
"""
import os
import subprocess
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), "..", "server", "seed-audio")
MINOR = [0, 2, 3, 5, 7, 8, 10]


def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)


def filt(x, freq, kind="low", order=2):
    return sosfilt(butter(order, np.clip(freq, 20, SR / 2 - 100), kind, fs=SR, output="sos"), x)


def saw(freq, n, phase=0.0, partials=24):
    t = np.arange(n) / SR
    out = np.zeros(n)
    for k in range(1, partials + 1):
        if freq * k > SR / 2.2:
            break
        out += np.sin(2 * np.pi * freq * k * t + phase * k) / k
    return out * 0.6


def env(n, a, d, curve=5.0):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-curve * t / d)


def add(buf, at, sig, gain=1.0, pan=0.0):
    i = int(at * SR)
    j = min(buf.shape[1], i + len(sig))
    if i >= buf.shape[1]:
        return
    left, right = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    buf[0, i:j] += sig[: j - i] * gain * left * 1.41
    buf[1, i:j] += sig[: j - i] * gain * right * 1.41


def kick(rng):
    n = int(0.42 * SR)
    t = np.arange(n) / SR
    f = 46 + 160 * np.exp(-t * 38)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 8)
    click = filt(rng.standard_normal(n), 3000, "high") * np.exp(-t * 320) * 0.25
    return np.tanh((body + click) * 1.9)


def snare(rng, metal=0.0):
    n = int(0.32 * SR)
    t = np.arange(n) / SR
    noise = filt(rng.standard_normal(n), 1500, "high") * np.exp(-t * 17)
    tone = (np.sin(2 * np.pi * 196 * t) + 0.6 * np.sin(2 * np.pi * 331 * t)) * np.exp(-t * 26)
    ring = sum(np.sin(2 * np.pi * f * t) for f in (1210, 1873, 2650)) * np.exp(-t * 20) * metal * 0.4
    return np.tanh(noise * 0.62 + tone * 0.6 + ring)


def hat(rng, length=0.05):
    n = int(max(length * 3, 0.06) * SR)
    t = np.arange(n) / SR
    return filt(rng.standard_normal(n), 7500, "high", 4) * np.exp(-t / length)


def bass808(midi, dur, drive, glide=None):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = np.full(n, hz(midi))
    if glide is not None:
        k = int(n * 0.55)
        f[k:] = hz(midi) * (hz(glide) / hz(midi)) ** np.minimum(1, np.arange(n - k) / (0.09 * SR))
    f = f * (1 + 0.6 * np.exp(-t * 55))
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 1.5 / max(dur, 0.2)) * np.minimum(1, t / 0.003)
    x *= np.minimum(1, (dur - t) / 0.02)
    return filt(np.tanh(x * drive) + 0.12 * np.tanh(x * drive * 4), 2600)


def pad(notes, dur, bright):
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros((2, n))
    for i, m in enumerate(notes):
        for side, cents in ((0, -7), (1, 7)):
            out[side] += saw(hz(m) * 2 ** (cents / 1200), n, phase=i * 1.7 + side, partials=14)
    shape = np.minimum(1, t / (dur * 0.3)) * np.minimum(1, (dur - t) / (dur * 0.2))
    lfo = 0.85 + 0.15 * np.sin(2 * np.pi * 0.23 * t)
    return np.stack([filt(out[c], bright) * shape * lfo for c in (0, 1)]) / len(notes)


def pluck(kind, midi, rng, dur=0.9):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(midi)
    if kind == "bell":
        mod = np.sin(2 * np.pi * f * 3.51 * t) * 3.2 * np.exp(-t * 6)
        return (np.sin(2 * np.pi * f * t + mod) + 0.3 * np.sin(4 * np.pi * f * t)) * np.exp(-t * 3.6)
    if kind == "rage":
        x = saw(f, n) + saw(f * 1.009, n, 1.1) + saw(f * 0.991, n, 2.3) + 0.5 * saw(f * 2, n)
        return np.tanh(filt(x, 5200) * 1.6) * env(n, 0.004, dur, 3.2)
    if kind == "keys":
        wob = 1 + 0.006 * np.sin(2 * np.pi * 4.3 * t + rng.random() * 6)
        ph = 2 * np.pi * np.cumsum(f * wob) / SR
        return (np.sin(ph) + 0.4 * np.sin(2 * ph) * np.exp(-t * 7) + 0.18 * np.sin(5 * ph) * np.exp(-t * 14)) * np.exp(-t * 3)
    x = filt(saw(f, n) + saw(f * 1.005, n, 0.7), 1500)
    return x * env(n, 0.01, dur, 3.4)


def reverb(x, seconds, damp, rng):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    out = np.zeros_like(x)
    for c in (0, 1):
        ir = filt(rng.standard_normal(n) * np.exp(-t * 6.2 / seconds), damp)
        ir[: int(0.012 * SR)] = 0
        out[c] = fftconvolve(x[c], ir / np.sqrt(np.sum(ir**2)))[: x.shape[1]]
    return out


TRACKS = {
    "emerald-nocturne": dict(bpm=142, root=42, lead="soft", prog=[0, 5, 3, 4], drive=2.6, bright=900, wet=0.34, hats=4, metal=0.1, swing=0.0, seed=1),
    "velvet-session-99": dict(bpm=138, root=36, lead="keys", prog=[0, 3, 5, 1], drive=1.8, bright=1200, wet=0.26, hats=2, metal=0.0, swing=0.13, seed=2),
    "after-hours-fader": dict(bpm=148, root=38, lead="rage", prog=[0, 0, 5, 6], drive=4.6, bright=2400, wet=0.18, hats=4, metal=0.25, swing=0.0, seed=3),
    "midnight-session": dict(bpm=132, root=45, lead="bell", prog=[0, 5, 2, 6], drive=1.6, bright=1100, wet=0.5, hats=2, metal=0.0, swing=0.05, seed=4),
    "rose-static": dict(bpm=140, root=43, lead="bell", prog=[0, 3, 5, 4], drive=2.2, bright=1400, wet=0.38, hats=4, metal=0.0, swing=0.0, seed=5),
    "studer-reel-01": dict(bpm=144, root=40, lead="rage", prog=[0, 1, 0, 6], drive=5.2, bright=700, wet=0.24, hats=4, metal=1.0, swing=0.0, seed=6),
}


def render(name, cfg):
    rng = np.random.default_rng(cfg["seed"])
    beat = 60 / cfg["bpm"]
    bar = beat * 4
    # Half-time trap feel: 20 bars, arranged as intro / drop / break / drop / tail.
    bars = 20
    n = int((bars * bar + 1.2) * SR)
    drums, low, mus = np.zeros((2, n)), np.zeros((2, n)), np.zeros((2, n))

    def degree(d, octave=0):
        return cfg["root"] + 12 * octave + MINOR[d % 7] + 12 * (d // 7)

    motif = [(0, 0), (1.5, 2), (2, 4), (3, 1), (4, 3), (5.5, 2), (6, 0), (7, -1)]
    if cfg["lead"] == "rage":
        motif = [(0, 0), (0.5, 0), (1, 2), (1.5, 0), (2.5, 4), (3, 3), (4, 0), (4.5, 0), (5, 2), (6, 6), (6.5, 4), (7, 3)]
    if cfg["lead"] == "keys":
        motif = [(0, 0), (0.75, 2), (1.5, 4), (3, 5), (4, 4), (5.25, 2), (6.5, 1)]

    kick_s, snare_s = kick(rng), snare(rng, cfg["metal"])
    for b in range(bars):
        t0 = b * bar
        chord = cfg["prog"][(b // 2) % 4]
        section = "intro" if b < 4 else "drop" if b < 10 else "break" if b < 12 else "drop2" if b < 19 else "tail"
        if b % 2 == 0:
            notes = [degree(chord + d, 1) for d in (0, 2, 4)] + [degree(chord, 2)]
            p = pad(notes, bar * 2 + 0.3, cfg["bright"] * (1.5 if section == "drop2" else 1))
            i = int(t0 * SR)
            j = min(n, i + p.shape[1])
            mus[:, i:j] += p[:, : j - i] * (0.42 if section in ("intro", "break", "tail") else 0.26)
            for pos, d in motif:
                if section == "tail" and pos > 2:
                    continue
                v = rng.uniform(0.8, 1.0)
                add(mus, t0 + pos * beat, pluck(cfg["lead"], degree(chord + d, 2), rng), 0.24 * v * (0.75 if section == "intro" else 1), rng.uniform(-0.45, 0.45))
                if section == "drop2" and pos in (0, 4):
                    add(mus, t0 + (pos + 0.5) * beat, pluck(cfg["lead"], degree(chord + d + 4, 3), rng, 0.6), 0.1 * v, 0.6)
        if section in ("drop", "drop2"):
            hits = [0, 1.5, 2.75] if b % 2 == 0 else [0, 0.75, 2.5, 3.5]
            for h in hits:
                add(drums, t0 + h * beat, kick_s, 0.82)
            add(drums, t0 + 2 * beat, snare_s, 0.62)
            subs = [(0, 1.45, None), (1.5, 1.2, None), (2.75, 1.2, degree(chord + 2) - 12)] if b % 2 == 0 else [(0, 0.72, None), (0.75, 1.7, None), (2.5, 1.45, degree(chord) - 24)]
            for h, d, g in subs:
                add(low, t0 + h * beat, bass808(degree(chord) - 12, d * beat, cfg["drive"], g), 0.52)
            steps = 4 * cfg["hats"] // 2
            for s in range(steps):
                at = s * 4 / steps
                sw = cfg["swing"] * beat if s % 2 else 0
                add(drums, t0 + at * beat + sw, hat(rng, 0.03 if s % 4 else 0.055), 0.17 * rng.uniform(0.6, 1), 0.2)
            if b % 4 == 3:
                for r in range(6):
                    add(drums, t0 + (3 + r / 6) * beat, hat(rng, 0.02), 0.09 + r * 0.02, -0.3 + r * 0.1)
        elif section == "break" and b % 2 == 1:
            for r in range(8):
                add(drums, t0 + (2 + r / 4) * beat, snare_s, 0.08 + r * 0.045)
        elif section == "intro" and b >= 2:
            for s in range(4):
                add(drums, t0 + s * beat, hat(rng, 0.05), 0.09, 0.2)
        elif section == "tail":
            add(drums, t0, kick_s, 0.8)
            add(low, t0, bass808(degree(chord) - 12, 3.4 * beat, cfg["drive"]), 0.5)

    # Kick ducks the music slightly, which is what makes the low end read on small speakers.
    duck = np.ones(n)
    level = filt(np.abs(drums).max(axis=0), 14)
    duck -= np.clip(level * 0.9, 0, 0.45)
    mus = np.stack([filt(m, 130, "high") for m in mus]) * duck
    space = reverb(mus + drums * 0.12, 2.6, 4200, rng)
    mix = drums + low + mus + space * cfg["wet"]
    mix += filt(rng.standard_normal(n), 3000) * 0.0018
    mix = np.tanh(mix * 1.25) / np.tanh(1.25)
    mix /= np.abs(mix).max() / 0.93
    fade = int(1.1 * SR)
    mix[:, -fade:] *= np.linspace(1, 0, fade) ** 2

    with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
        wavfile.write(tmp.name, SR, (mix.T * 32767).astype(np.int16))
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", tmp.name, "-b:a", "128k", "-map_metadata", "-1", os.path.join(OUT, f"{name}.mp3")],
            check=True,
        )


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for track, config in TRACKS.items():
        render(track, config)
        print("rendered", track)
