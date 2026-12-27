"""Screen rated takes and keep the best one per phrase.

python choose_phrases.py TAKES ASR_MODEL_DIR        (TAKES holds scores.json)

A take must say exactly the right words, sound like Serena, and fit between
reps. Among those, the one that sounds most like its intended feeling wins.
A phrase whose best take is no livelier than the shipped one is left out, and
balance_voice.py then keeps the earlier reading.
Writes voice/phrases.flac, voice/phrases.json and TAKES/screening.json.
"""

import json
import re
import sys
from pathlib import Path

import numpy as np
import parselmouth as pm
import sherpa_onnx
import soundfile as sf
from scipy.signal import resample_poly

from render_phrases import PHRASES

RATE = 24000
takes, model = map(Path, sys.argv[1:3])
rated = json.loads((takes / "scores.json").read_text(encoding="utf8"))
asr = sherpa_onnx.OfflineRecognizer.from_paraformer(
    paraformer=str(model / "model.int8.onnx"), tokens=str(model / "tokens.txt"), num_threads=4
)
index = json.loads(Path("audio/zh.json").read_text())
# The recogniser confuses these homophones in every reading, old and new.
SAME = [("宽关节", "髋关节"), ("伊力", "毅力"), ("啦", "了"), ("阿", "啊")]


def plain(text):
    text = re.sub(r"[，。！、？\s]", "", text)
    for heard, meant in SAME:
        text = text.replace(heard, meant)
    return text


def hear(x):
    stream = asr.create_stream()
    stream.accept_waveform(16000, np.pad(resample_poly(x, 2, 3), (2000, 3600)).astype(np.float32))
    asr.decode_stream(stream)
    return stream.result.text


def trim(x):
    active = np.flatnonzero(abs(x) > 0.006 * max(1, abs(x).max() / 0.5))
    y = x[max(0, active[0] - 480) : active[-1] + 1200].copy()
    y[:120] *= np.linspace(0, 1, 120)
    y[-480:] *= np.linspace(1, 0, 480)
    return y


def melody(x):
    """Median pitch and its 10-90 % range in semitones, and rough voicing."""
    f = pm.Sound(x, RATE).to_pitch(0.01, 110, 600).selected_array["frequency"]
    f = 12 * np.log2(f[f > 0] / 264)
    low, middle, high = np.percentile(f, [10, 50, 90])
    clear = pm.Sound(x, RATE).to_harmonicity_cc().values
    return round(float(middle), 2), round(float(high - low), 2), round(float(clear[clear > -100].mean()), 1)


# The classifier hears "happy" in flat readings too, so liveliness is measured
# as well: how far the voice moves, and how much it lifts.
WELCOME = {
    "triumph": {"happy": 1.0, "surprised": 0.9},
    "push": {"happy": 1.0, "surprised": 1.0, "angry": 0.5},
    "delight": {"happy": 1.0, "surprised": 0.8},
    "care": {"happy": 1.0, "surprised": 0.6, "neutral": 0.3},
    "alert": {"surprised": 1.0, "angry": 0.7, "happy": 0.6},
}


def usable(row):
    # Excitement moves the voice print. Below 0.43 it stops sounding like Serena.
    return row["exact"] and row["speaker"] >= 0.43 and row["seconds"] <= 3.4


def liveliness(row, feeling, shipped):
    warmth = sum(row["emotion"].get(name, 0) * weight for name, weight in WELCOME[feeling].items())
    return round(
        row["range"] / 3 + row["pitch"] / 4 + 2 * warmth
        + 4 * min(0, row["speaker"] - 0.62) - max(0, row["seconds"] - shipped["seconds"] - 0.4), 3
    )


pack, _ = sf.read("audio/zh.mp3")
old = {k: pack[round(a * RATE) : round((a + d) * RATE)] for k, (a, d) in index.items() if not k.isdecimal()}
report = {}
for key, (text, feeling) in PHRASES.items():
    rows = []
    for name in sorted(n for n in rated["takes"] if n.split("-")[0] == key):
        x = trim(sf.read(takes / (name + ".wav"))[0])
        middle, spread, clear = melody(x)
        heard = hear(x)
        rows.append({
            "take": name, "heard": heard, "exact": plain(heard) == plain(text), "seconds": round(len(x) / RATE, 2),
            "pitch": middle, "range": spread, "clarity": clear, **rated["takes"][name],
        })
    middle, spread, clear = melody(old[key])
    shipped = {
        "seconds": index[key][1], "pitch": middle, "range": spread, "clarity": clear, **rated["shipped"][key]
    }
    for row in rows:
        row["usable"] = bool(usable(row))
        row["score"] = liveliness(row, feeling, shipped)
    shipped["score"] = liveliness(shipped, feeling, shipped)
    best = max((row for row in rows if row["usable"]), key=lambda row: row["score"])
    report[key] = {
        "text": text, "feeling": feeling, "chosen": best["take"], "takes": rows, "shipped": shipped,
    }
(takes / "screening.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf8")
print("screened", sum(len(r["takes"]) for r in report.values()), "takes")

chosen, clips, pos = {}, [], 0
for key, row in report.items():
    best = next(r for r in row["takes"] if r["take"] == row["chosen"])
    if best["score"] <= row["shipped"]["score"]:
        print(key, "keeps the shipped reading")
        continue
    x = trim(sf.read(takes / (row["chosen"] + ".wav"))[0])
    chosen[key] = {"take": row["chosen"], "text": row["text"], "feeling": row["feeling"], "span": [pos, len(x)]}
    clips.append(x)
    pos += len(x)
    was = row["shipped"]
    top = lambda r: max(r["emotion"], key=r["emotion"].get)
    print(f"{key:10} {row['chosen']:20} score {was['score']:5.2f} -> {best['score']:5.2f}  range {was['range']:5.2f} -> "
          f"{best['range']:5.2f}  pitch {was['pitch']:5.2f} -> {best['pitch']:5.2f}  {was['seconds']:.2f}s -> "
          f"{best['seconds']:.2f}s  speaker {best['speaker']}  {top(was)} -> {top(best)}  "
          f"usable {sum(r['usable'] for r in row['takes'])}")
sf.write("voice/phrases.flac", np.concatenate(clips), RATE, subtype="PCM_16")
Path("voice/phrases.json").write_text(json.dumps(chosen, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
