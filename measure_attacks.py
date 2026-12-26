"""Measure when each clip's beat is heard, so numbers can be aligned to a rep.

A spoken number is perceived at the onset of its first vowel, not at the first
sample: 三 starts with a long, soft consonant while 一 speaks at once.
Python 3.12, numpy, scipy and soundfile. Example: python measure_attacks.py audio
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfiltfilt

VOWEL = {"zh": (150, 1500), "en": (150, 1500)}


def attack(x, rate, band):
    voiced = butter(2, band, "bandpass", fs=rate, output="sos")
    smooth = butter(2, 25, fs=rate, output="sos")
    pad = rate // 10
    envelope = sosfiltfilt(smooth, abs(sosfiltfilt(voiced, np.pad(x, pad))))
    # The first syllable only. Later syllables can be louder.
    first = envelope[pad : pad + round(0.26 * rate)]
    return round(float(np.argmax(first > 0.4 * first.max())) / rate * 1000)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    report = {}
    for language, band in VOWEL.items():
        signal, rate = sf.read(folder / f"{language}.mp3")
        index = json.loads((folder / f"{language}.json").read_text())
        report[language] = {
            key: attack(signal[round(a * rate) : round((a + d) * rate)], rate, band)
            for key, (a, d) in index.items()
        }
        values = [v for k, v in report[language].items() if k.isdigit()]
        print(language, "attack ms p5/median/p95", np.percentile(values, [5, 50, 95]))
    (folder / "attacks.json").write_text(json.dumps(report))
