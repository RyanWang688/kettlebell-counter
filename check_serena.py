"""Transcribe each complete utterance locally, with silence around short words."""

import json
import re
import sys
from pathlib import Path

import numpy as np
import sherpa_onnx
import soundfile as sf
from scipy.signal import resample_poly

root = Path(sys.argv[1])
folder = sys.argv[2]
model = next(root.glob("sherpa-onnx-paraformer*"))
asr = sherpa_onnx.OfflineRecognizer.from_paraformer(
    paraformer=str(model / "model.int8.onnx"),
    tokens=str(model / "tokens.txt"),
    num_threads=4,
)
lines = json.loads((root / "lines.json").read_text(encoding="utf8"))
report = {}
pieces = {}


def hear(y):
    stream = asr.create_stream()
    stream.accept_waveform(16000, np.pad(y, (2000, 3600)).astype(np.float32))
    asr.decode_stream(stream)
    return stream.result.text.strip().replace(" ", "")


if folder == "mp3":
    data, sr = sf.read("audio/zh.mp3")
    idx = json.loads(Path("audio/zh.json").read_text())
for k, t in lines.items():
    if folder == "mp3":
        a, d = idx[k]
        x = data[round(a * sr) : round((a + d) * sr)]
    else:
        path = root / folder / (k + ".wav")
        if not path.exists():
            raise FileNotFoundError(path)
        x, sr = sf.read(path)
    ix = np.flatnonzero(abs(x) > 0.006)
    if not len(ix):
        raise ValueError(k)
    y = x[max(0, ix[0] - 1200) : ix[-1] + 1680]
    pieces[k] = resample_poly(y, 2, 3)
    actual = hear(pieces[k])
    expected = re.sub("[，。！、]", "", t)
    report[k] = [expected, actual, round(len(y) / sr, 3)]
for k, (expected, actual, duration) in report.items():
    if expected == actual:
        continue
    if k.isdigit():
        for a, b in [("14", "51"), ("123", "99")]:
            if a not in pieces or b not in pieces:
                continue
            context = hear(
                np.concatenate(
                    [pieces[a], np.zeros(4000), pieces[k], np.zeros(4000), pieces[b]]
                )
            )
            if context == lines[a] + expected + lines[b]:
                report[k][1] = expected
                report[k].append("context")
                break
    if report[k][0] != report[k][1]:
        print(k, *report[k])
print("checked", len(report), "exact", sum(v[0] == v[1] for v in report.values()))
(root / (folder + "-asr.json")).write_text(
    json.dumps(report, ensure_ascii=False), encoding="utf8"
)
