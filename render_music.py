"""Compose and render the training music: python render_music.py audio

Every track is original, written for this app and synthesised here. No samples
or third-party recordings are used, so there is no licence to clear.

The tracks are arranged around the coach. The Mandarin numbers open near B3 and
close near D4, with most energy from 125 Hz to 2 kHz. The keys share C and D,
melodies sit two octaves above the voice, and a broad dip near 1 kHz leaves
room for the words. 80 beats a minute gives two beats to a rep at the reference
pace of 40. The fast track counts the same time double.
"""

import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, lfilter, sosfilt

RATE = 44100
STEP = 60 / 80 / 4
BARS = 8
LOOP = round(BARS * 16 * STEP * RATE)
TAIL = 3 * RATE
# Files carry this much of the next repeat. The player cuts one full loop from
# the middle, so the padding that MP3 adds cannot open a gap.
EXTRA = RATE
LOUDNESS = -21.0

rng = np.random.default_rng(7)
HISS = rng.standard_normal(2 * RATE)


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def band(x, kind, cutoff, order=2):
    return sosfilt(butter(order, cutoff, kind, fs=RATE, output="sos"), x)


def loudness(x):
    """Integrated loudness of one repeat (ITU-R BS.1770, no gating)."""
    b1 = [1.53090959, -2.65116903, 1.16916686]
    a1 = [1, -1.66363794, 0.71259543]
    y = lfilter([1, -2, 1], [1, -1.98916967, 0.98919903], lfilter(b1, a1, np.tile(x, 2)))
    return -0.691 + 10 * np.log10((y[:, LOOP:] ** 2).mean(1).sum())


def presence(x, centre=1000, gain=-6, q=0.6):
    """Peaking filter that opens a space for speech."""
    a, w = 10 ** (gain / 40), 2 * np.pi * centre / RATE
    alpha = np.sin(w) / (2 * q)
    b = np.array([1 + alpha * a, -2 * np.cos(w), 1 - alpha * a])
    d = np.array([1 + alpha / a, -2 * np.cos(w), 1 - alpha / a])
    return lfilter(b / d[0], d / d[0], x)


class Studio:
    def __init__(self):
        self.drums, self.tune, self.room = np.zeros((3, 2, LOOP + TAIL))
        self.pump = np.ones(LOOP + TAIL)

    def add(self, bus, at, sound, volume, pan=0.0):
        start = round(at * RATE)
        sound = sound[: bus.shape[1] - start]
        for side, share in enumerate((np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4))):
            bus[side, start : start + len(sound)] += sound * volume * share * 2**0.5

    def note(self, note, length, release, shape, attack=0.006, detune=0.0):
        """Band-limited tone. shape(n, f) is the level of harmonic n at f Hz."""
        t = np.arange(round((length + release) * RATE)) / RATE
        f = hz(note) * 2 ** (detune / 1200)
        y = sum(shape(n, n * f) * np.sin(2 * np.pi * n * f * t + n) for n in range(1, 40) if n * f < 15000)
        fall = np.exp(-5 * np.maximum(0, t - length) / release)
        fade = np.clip((t[-1] - t) / 0.01, 0, 1)
        return y * np.minimum(1, t / attack) * fall * fade

    def kick(self, at, volume, low=48, duck=0.55):
        t = np.arange(round(0.32 * RATE)) / RATE
        f = low + 130 * np.exp(-t / 0.028)
        body = np.sin(2 * np.pi * np.cumsum(f) / RATE) * np.exp(-t / 0.085) * np.clip((0.32 - t) / 0.02, 0, 1)
        # Small speakers carry only the knock and the click.
        knock = np.sin(2 * np.pi * 330 * t) * np.exp(-t / 0.022) * 0.35
        click = band(HISS[: len(t)], "bandpass", [2000, 5000]) * np.exp(-t / 0.005) * 0.22
        self.add(self.drums, at, body + knock + click, volume)
        start = round(at * RATE)
        dip = 1 - duck * np.exp(-np.arange(round(0.3 * RATE)) / RATE / 0.09)
        part = self.pump[start : start + len(dip)]
        part[:] = np.minimum(part, dip[: len(part)])

    def clap(self, at, volume):
        t = np.arange(round(0.3 * RATE)) / RATE
        env = sum((t >= d) * np.exp(-np.maximum(0, t - d) / k) for d, k in ((0, 0.004), (0.011, 0.004), (0.023, 0.055)))
        y = band(HISS[: len(t)], "bandpass", [1700, 6000]) * env
        self.add(self.drums, at, y, volume)
        self.add(self.room, at, y, volume * 0.35)

    def hat(self, at, volume, length=0.035, pan=0.15):
        n = round(length * 6 * RATE)
        start = round(at * 977) % RATE
        y = band(HISS[start : start + n], "highpass", 7000) * np.exp(-np.arange(n) / RATE / length)
        self.add(self.drums, at, y, volume, pan)

    def bass(self, note, at, length, volume, bright=500):
        y = self.note(note, length, 0.08, lambda n, f: (1.3 if n == 1 else 1 / n) / (1 + (f / bright) ** 3))
        self.add(self.tune, at, np.tanh(1.4 * y), volume)

    def chord(self, notes, at, length, volume, bright=900, attack=0.01, release=0.3, send=0.3):
        for i, note in enumerate(notes):
            for detune, pan in ((-8, -0.6), (0, 0), (8, 0.6)):
                y = self.note(note, length, release, lambda n, f: 1 / n / (1 + (f / bright) ** 2), attack, detune + i)
                self.add(self.tune, at, y, volume / len(notes), pan)
                self.add(self.room, at, y, volume * send / len(notes), -pan)

    def keys(self, notes, at, length, volume):
        """Soft electric piano: a tine that fades faster than its body."""
        for i, note in enumerate(notes):
            body = self.note(note, 0.02, length, lambda n, f: {1: 1, 2: 0.25, 3: 0.08}.get(n, 0))
            tine = self.note(note, 0.01, length / 4, lambda n, f: {4: 0.16, 7: 0.07}.get(n, 0))
            body[: len(tine)] += tine
            pan = (i - 1) * 0.4
            self.add(self.tune, at + i * 0.008, body, volume / len(notes), pan)
            self.add(self.room, at, body, volume * 0.4 / len(notes), -pan)

    def bell(self, note, at, volume, length=0.4, pan=0.0):
        y = self.note(note, 0.005, length, lambda n, f: {1: 1, 2: 0.2, 3: 0.12}.get(n, 0), 0.003)
        self.add(self.drums, at, y, volume, pan)
        self.add(self.room, at, y, volume * 0.6, -pan)
        # A dotted echo keeps the line moving without more notes.
        self.add(self.drums, at + 3 * STEP, y, volume * 0.35, -pan)

    def master(self):
        t = np.arange(round(1.8 * RATE)) / RATE
        hall = np.stack([band(rng.standard_normal(len(t)), "bandpass", [350, 7000]) * np.exp(-t / 0.35) for _ in range(2)])
        hall /= np.sqrt((hall**2).sum(1, keepdims=True))
        wet = np.stack([fftconvolve(self.room[i], hall[i])[: LOOP + TAIL] for i in range(2)])
        mix = self.drums + presence((self.tune + 0.5 * wet) * self.pump)
        # What rings on past the end belongs to the start of the next repeat.
        loop = mix[:, :LOOP].copy()
        loop[:, :TAIL] += mix[:, LOOP:]
        loop *= 10 ** ((LOUDNESS - loudness(loop)) / 20)
        peak = abs(loop).max()
        assert peak < 0.95, peak
        return loop


def power(s, bar, at):
    """Heavy half-time groove in C minor."""
    time = lambda n: at + n * STEP
    root, *upper = [[36, 55, 60, 63], [32, 56, 60, 63], [29, 56, 60, 65], [31, 55, 58, 62]][bar // 2]
    for n in [0, 7, 10, 14] if bar % 2 else [0, 7, 10]:
        s.kick(time(n), 0.62 if n else 0.8)
    s.clap(time(4), 0.55)
    s.clap(time(12), 0.55)
    for n in range(0, 16, 2):
        s.hat(time(n), 0.14 if n % 4 else 0.09)
    if bar % 4 == 3:
        for n in (13, 13.5, 14.5, 15, 15.5):
            s.hat(time(n), 0.1, 0.02, -0.3)
    for n, length in ((0, 5), (7, 2), (10, 4)):
        s.bass(root + 12, time(n), length * STEP, 0.3)
    s.chord(upper, time(0), 0.18, 0.55)
    s.chord(upper, time(6), 0.08, 0.42)
    if bar % 2:
        s.chord([n + 12 for n in upper], time(11), 0.06, 0.2)
    if bar > 1:
        for n, i in ((2, 0), (5, 1), (11, 2)) if bar % 2 else ((3, 2), (6, 1)):
            s.bell(upper[i] + 36, time(n), 0.05, pan=0.4 - 0.4 * i)


def drive(s, bar, at):
    """Fast four-to-the-floor in A minor."""
    time = lambda n: at + n * STEP
    root, *upper = [[33, 57, 60, 64], [29, 57, 60, 65], [36, 55, 60, 64], [31, 55, 59, 62]][bar // 2]
    for n in range(0, 16, 2):
        s.kick(time(n), 0.66, 52, 0.75)
        s.hat(time(n + 1), 0.2, 0.045)
        if n % 4 == 2:
            s.clap(time(n), 0.36)
        s.bass(root + 12, time(n + 1), 0.6 * STEP, 0.3, 700)
        s.bass(root + (24 if n % 8 == 6 else 12), time(n + 0.5), 0.3 * STEP, 0.22, 700)
    s.chord(upper, at, 15 * STEP, 0.5, 1000, 0.05, 0.25, 0.25)
    order = (0, 1, 2, 1, 0, 2, 1, 2)
    for n in range(16):
        if bar > 1 or n % 4 == 0:
            s.bell(upper[order[n % 8]] + 36, time(n), 0.022 if n % 4 else 0.036, 0.14, 0.5 if n % 2 else -0.5)


def focus(s, bar, at):
    """Relaxed keys in C major with a light swing."""
    time = lambda n: at + n * STEP + (0.03 if n % 2 else 0)
    root, *upper = [[29, 57, 60, 64], [28, 55, 59, 62], [26, 53, 57, 60], [36, 52, 55, 59]][bar // 2]
    for n in [0, 7, 10] if bar % 2 else [0, 10]:
        s.kick(time(n), 0.36 if n else 0.48, 52, 0.3)
    s.clap(time(4), 0.2)
    s.clap(time(12), 0.2)
    for n in range(16):
        if n % 4 != 3:
            s.hat(time(n), 0.045 if n % 2 else 0.08, 0.025)
    for n, length in ((0, 6), (7, 2), (10, 5)):
        s.bass(root + 12, time(n), length * STEP, 0.24, 380)
    s.keys(upper, time(0), 1.6, 0.9)
    s.keys(upper[1:] if bar % 2 else upper, time(9 if bar % 2 else 7), 1.2, 0.6)
    if bar % 2:
        for n, i in ((4, 2), (6, 1), (13, 0)):
            s.bell(upper[i] + 36, time(n), 0.03, 0.7, 0.3 * (i - 1))


if __name__ == "__main__":
    out = Path(sys.argv[1])
    for name, write in (("power", power), ("drive", drive), ("focus", focus)):
        studio = Studio()
        for bar in range(BARS):
            write(studio, bar, bar * 16 * STEP)
        loop = studio.master()
        padded = np.concatenate([loop, loop[:, :EXTRA]], 1)
        path = out / f"music-{name}.mp3"
        sf.write(path, padded.T, RATE, format="MP3", subtype="MPEG_LAYER_III", bitrate_mode="CONSTANT", compression_level=0.62)
        print(name, f"{loudness(loop):.1f} LUFS, peak {abs(loop).max():.2f}, {path.stat().st_size // 1024} KB")
