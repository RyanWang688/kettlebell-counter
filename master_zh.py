"""Master whole utterances, then measure the actual decoded MP3."""

import json
import sys
from pathlib import Path

import numpy as np
import parselmouth as pm
import pyloudnorm as pyln
import soundfile as sf

root = Path(sys.argv[1])
lines = json.loads((root / "lines.json").read_text(encoding="utf8"))
rate = 24000
meter = pyln.Meter(rate, block_size=0.2)
clean = root / "clean"
clean.mkdir(exist_ok=True)


def master(k, x):
    j = np.flatnonzero(abs(x) > 0.006)
    x = x[max(0, j[0] - 720) : j[-1] + 1200].copy()
    # Smooth timing differences without changing the Mandarin pitch contour.
    if k.isdigit():
        target = [0, 0.35, 0.57, 0.65, 0.81, 0.96][len(lines[k])]
        factor = (target + 0.06) / (len(x) / rate)
        if abs(factor - 1) > 0.07:
            factor = float(np.clip(factor**0.84, 0.78, 1.20))
            x = (
                pm.praat.call(
                    pm.Sound(x, rate), "Lengthen (overlap-add)", 110, 500, factor
                )
                .values[0]
                .copy()
            )
    # Keep the original tone contour while easing the pitch rise after 24.
    ratios = {"25": 0.89, "26": 0.917, "30": 0.94}
    if k in ratios:
        call = pm.praat.call
        manipulation = call(pm.Sound(x, rate), "To Manipulation", 0.01, 110, 500)
        tier = call(manipulation, "Extract pitch tier")
        call(tier, "Multiply frequencies", 0, len(x) / rate, ratios[k])
        call([tier, manipulation], "Replace pitch tier")
        x = call(manipulation, "Get resynthesis (overlap-add)").values[0].copy()
    x[:180] *= np.linspace(0, 1, 180)
    x[-480:] *= np.linspace(1, 0, 480)
    x *= 10 ** ((-20 - meter.integrated_loudness(x)) / 20)
    # Round only isolated peaks instead of quieting the entire number.
    peaks = abs(x) > 0.75
    x[peaks] = np.sign(x[peaks]) * (
        0.75 + 0.14 * np.tanh((abs(x[peaks]) - 0.75) / 0.14)
    )
    return x


def measure(k, x):
    f = pm.Sound(x, rate).to_pitch(0.01, 110, 500).selected_array["frequency"]
    f = f[f > 0]
    frames = x[: len(x) // 240 * 240].reshape(-1, 240)
    active = np.where(np.max(abs(frames), axis=1) > 0.012)[0]
    return [
        round(float(v), 2)
        for v in (
            len(x) / rate,
            meter.integrated_loudness(x),
            20 * np.log10(max(abs(x))),
            *np.percentile(f, [5, 50, 95]),
            (np.diff(active).max() - 1) * 10,
        )
    ]


idx = {}
chunks = []
pos = 0
for k in lines:
    path = root / "raw" / (k + ".wav")
    if not path.exists() and "--preview" in sys.argv:
        continue
    x, s = sf.read(path)
    assert s == rate
    x = master(k, x)
    sf.write(clean / path.name, x, s)
    idx[k] = [round(pos / s, 6), round(len(x) / s, 6)]
    # Set onset spacing in the audio itself. Preserve the entire release
    # even for longer counts, and let the cadence open up at 10 and 100.
    if k.isdigit() and int(k) < 500:
        i = int(k)
        beat = (
            0.68
            + 0.21 * np.clip((i - 7) / 5, 0, 1)
            + 0.26 * np.clip((i - 96) / 12, 0, 1)
        )
        gap = int(np.clip(round(beat * s) - len(x), 0.075 * s, 0.31 * s))
    else:
        gap = round(0.36 * s)
    chunks.extend([x, np.zeros(gap)])
    pos += len(x) + gap
if "--preview" in sys.argv:
    report = {k: measure(k, x) for k, x in zip(idx, chunks[::2])}
else:
    assert len(idx) == 522
    dest = Path("audio")
    dest.mkdir(exist_ok=True)
    sf.write(
        dest / "zh.mp3",
        np.concatenate(chunks),
        rate,
        bitrate_mode="CONSTANT",
        compression_level=0.45,
    )
    (dest / "zh.json").write_text(json.dumps(idx, indent=1))
    decoded, s = sf.read(dest / "zh.mp3")
    assert len(decoded) == pos and s == rate
    report = {
        k: measure(k, decoded[round(t * s) : round((t + d) * s)])
        for k, (t, d) in idx.items()
    }
    (dest / "checks.json").write_text(json.dumps(report, indent=1))
    assert all(
        -21.5 < r[1] < -19 and r[2] < 0 and (not k.isdecimal() or r[6] < 150)
        for k, r in report.items()
    )
for col in range(7):
    a = sorted((v[col], k) for k, v in report.items() if k.isdecimal())
    print(col, a[:4], a[-4:])
print("total", len(idx), pos / rate)
