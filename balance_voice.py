"""Rebuild release packs from the reviewed f374a52 audio directory.

Use a clean copy of that directory as INPUT (not the already mastered packs).
Python 3.12, soundfile 0.14, numpy, scipy, praat-parselmouth 0.4.7,
pyloudnorm 0.2 and pytsmod 0.3.8. Example: python balance_voice.py INPUT audio
"""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import parselmouth as pm
import pyloudnorm as pyln
import pytsmod
import soundfile as sf
from scipy.signal import butter, sosfiltfilt, resample_poly

from consistent_voice import describe, even_out

RATE = 24000
METER = pyln.Meter(RATE, block_size=.2)
# libsndfile's constant bitrate MP3 encoder attenuates by ~0.45 LU.
TARGET = -20.0
ORIGINAL = {"zh": ("0afcb0b6", "f1d4752b"), "en": ("2973be28", "8bd3cf73")}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()[:8]


def level(x):
    x = x * 10 ** ((TARGET - METER.integrated_loudness(x)) / 20)
    # Round isolated peaks, retaining headroom for intersample overshoot.
    peak = abs(x) > .68
    x[peak] = np.sign(x[peak]) * (.68 + .13 * np.tanh((abs(x[peak]) - .68) / .13))
    return x


def compact_halfway(x):
    # Keep both clauses and a natural breath. First remove excess pause,
    # then compress the remaining speech without raising its pitch.
    active = np.flatnonzero(abs(x) > .002)
    i = np.diff(active).argmax()
    left, right = active[i], active[i + 1]
    pad = round(.050 * RATE)
    if right - left > 2 * pad:
        x = np.concatenate([x[:left + pad], x[right - pad:]])
    return pytsmod.wsola(x, 1.320 * RATE / len(x), win_size=720,
                         syn_hop_size=360, tolerance=180)


def english(key, x):
    if key == "halfway":
        x = compact_halfway(x)
    if key.isdecimal():
        # Remove low-level padding only. The pieces must also work alone.
        active = np.flatnonzero(abs(x) > .0015)
        x = x[max(0, active[0] - 192):active[-1] + 384].copy()
        n = int(key)
        # Worst case: 100 + 70 + 7, with two 12 ms joins.
        limit = .465 if n >= 100 else .365 if n >= 50 else .320 if n < 10 else .660
        if len(x) > limit * RATE:
            x = pytsmod.wsola(x, limit * RATE / len(x), win_size=720,
                              syn_hop_size=360, tolerance=180)
        x[:48] *= np.linspace(0, 1, 48)
        x[-120:] *= np.linspace(1, 0, 120)
    return level(x)


# Reviewed transitions. Scale existing pitch contours, preserving lexical tones.
# On "399" the outlier is confined to the opening, not the last syllable.
RATIOS = {"121": 1.06, "122": .91, "123": .93, "209": .90, "220": .93,
          "275": .92, "290": .90, "295": .93, "329": .94, "362": .94,
          "363": 1.04, "398": 1.05, "409": .96, "410": 1.05,
          "399": .89}
SHELF_DB = {"121": 7, "122": -8, "123": -4, "147": -3, "157": -3,
            "231": 3, "248": -4, "450": 4}


def mandarin(key, x):
    if key in RATIOS:
        call = pm.praat.call
        manipulation = call(pm.Sound(x, RATE), "To Manipulation", .01, 90, 500)
        tier = call(manipulation, "Extract pitch tier")
        scaled = call("Create PitchTier", "scaled", 0, len(x) / RATE)

        for i in range(1, call(tier, "Get number of points") + 1):
            t = call(tier, "Get time from index", i)
            f = call(tier, "Get value at index", i)
            weight = np.clip((.52 - t) / .18, 0, 1) if key == "399" else 1
            ratio = 1 + (RATIOS[key] - 1) * weight
            call(scaled, "Add point", t, f * ratio)
        call([scaled, manipulation], "Replace pitch tier")
        x = call(manipulation, "Get resynthesis (overlap-add)").values[0].copy()
    if key in SHELF_DB:
        high = sosfiltfilt(butter(2, 1900, "highpass", fs=RATE, output="sos"), x)
        # Match the brightness of repeated openings and leave the endings intact.
        times = np.arange(len(x)) / RATE
        fade = np.clip((.55 - times) / .2, 0, 1)
        x = x + high * (10 ** (SHELF_DB[key] * fade / 20) - 1)
    return level(x)


def measure(x):
    f = pm.Sound(x, RATE).to_pitch(.01, 110, 500).selected_array["frequency"]
    frames = x[:len(x) // 240 * 240].reshape(-1, 240)
    active = np.flatnonzero(np.max(abs(frames), axis=1) > .012)
    return [round(float(v), 2) for v in (
        len(x) / RATE, METER.integrated_loudness(x), 20 * np.log10(max(abs(x))),
        *np.percentile(f[f > 0], [5, 50, 95]), (np.diff(active).max() - 1) * 10)]


def read_clip(signal, offset, duration):
    return signal[round(offset * RATE):round((offset + duration) * RATE)]


def expressive(data, index):
    """Replace the coaching phrases, which follow the counts, with the
    expressive takes selected in voice/phrases.json."""
    spans = json.loads(Path("voice/phrases.json").read_text(encoding="utf8"))
    takes, sr = sf.read("voice/phrases.flac")
    assert sr == RATE
    phrases = [k for k in index if not k.isdecimal()]
    assert set(spans) <= set(phrases)
    start = min(index[k][0] for k in phrases)
    assert start >= max(sum(index[k]) for k in index if k.isdecimal())
    pos = round(start * RATE)
    pieces = [data[:pos]]
    for key in phrases:
        if key in spans:
            begin, length = spans[key]["span"]
            x = level(takes[begin:begin + length].copy())
        else:
            x = level(read_clip(data, *index[key]).copy())
        index[key] = [round(pos / RATE, 6), round(len(x) / RATE, 6)]
        pieces += [x, np.zeros(round(.36 * RATE))]
        pos += len(pieces[-2]) + len(pieces[-1])
    return np.concatenate(pieces)


def build(source, dest, lang):
    path = source / f"{lang}.mp3"
    raw_index = path.with_suffix(".json").read_text()
    index_digest = hashlib.sha256(raw_index.encode()).hexdigest()[:8]
    if (digest(path), index_digest) != ORIGINAL[lang]:
        raise ValueError(f"Use original f374a52 audio for {lang}, not a remastered pack")
    data, sr = sf.read(path)
    assert sr == RATE
    index = json.loads(raw_index)
    chunks, pos = [], 0
    if lang == "zh":
        numbers = {int(k): mandarin(k, read_clip(data, *t)) for k, t in index.items() if k.isdecimal()}
        evened = {str(n): level(y) for n, y in even_out(numbers).items()}
        data = expressive(data, index)
    for key, timing in index.items():
        x = read_clip(data, *timing)
        if lang == "zh" and key not in evened:
            continue
        if lang == "zh":
            # Preserve all onsets and the original count-preview beat.
            y = evened[key]
            x[:len(y)] = y
            if len(y) < len(x):
                x[len(y):] = 0
                index[key] = [timing[0], round(len(y) / RATE, 6)]
        else:
            y = english(key, x)
            index[key] = [round(pos / RATE, 6), round(len(y) / RATE, 6)]
            chunks.extend([y, np.zeros(2640)])
            pos += len(y) + 2640
    if chunks:
        data = np.concatenate(chunks)
    mp3 = dest / f"{lang}.mp3"
    sf.write(mp3, data, RATE, bitrate_mode="CONSTANT", compression_level=.45)
    if lang == "zh":
        mp3.with_suffix(".json").write_text(json.dumps(index, indent=1))
    else:
        mp3.with_suffix(".json").write_text(json.dumps(index))
    decoded, sr = sf.read(mp3)
    assert sr == RATE and len(decoded) == len(data)
    report = {}
    for key, timing in index.items():
        y = read_clip(decoded, *timing)
        r = report[key] = measure(y)
        peak = 20 * np.log10(max(abs(resample_poly(y, 4, 1))))
        assert -21.1 < r[1] < -19.8 and peak <= -1, (key, r, peak)
        if lang == "zh" and key.isdecimal():
            assert r[-1] < 150, (key, r)
            # Opening and ending pitch (semitones from 264 Hz) and brightness
            # (dB). voice.test.mjs compares readings of the same words.
            r.extend(round(float(v), 2) for v in describe(y)[0])
    if lang == "zh":
        (dest / "checks.json").write_text(json.dumps(report, indent=1))
    print(lang, len(index), digest(mp3), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.destination.resolve():
        parser.error("Use a separate output directory")
    args.destination.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.destination) as work:
        for lang in ["en", "zh"]:
            build(args.source, Path(work), lang)
        for path in Path(work).iterdir():
            path.replace(args.destination / path.name)
