"""Rate rendered takes: python score_phrases.py TAKES SPEAKER_MODEL OUT.json

For every take and for the shipped phrase it would replace:
emotion   probabilities from emotion2vec+ (an independent model)
speaker   voice-print similarity to Serena's shipped counts
"""

import json
import sys
from pathlib import Path

import numpy as np
import sherpa_onnx
import soundfile as sf
from funasr import AutoModel
from scipy.signal import resample_poly

takes, speaker_model, out = map(Path, sys.argv[1:4])
extractor = sherpa_onnx.SpeakerEmbeddingExtractor(
    sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(speaker_model), num_threads=4)
)
emotions = AutoModel(model="emotion2vec/emotion2vec_plus_large", hub="hf", disable_update=True)


def voice_print(x):
    stream = extractor.create_stream()
    stream.accept_waveform(16000, x.astype(np.float32))
    stream.input_finished()
    v = np.array(extractor.compute(stream))
    return v / np.linalg.norm(v)


def feeling(x):
    result = emotions.generate(x.astype(np.float32), granularity="utterance", extract_embedding=False)[0]
    return {label.split("/")[-1]: round(float(score), 4) for label, score in zip(result["labels"], result["scores"])}


pack, rate = sf.read("audio/zh.mp3")
index = json.loads(Path("audio/zh.json").read_text())
clip = lambda key: resample_poly(pack[round(index[key][0] * rate) : round(sum(index[key]) * rate)], 2, 3)
# Several counts in a row give a steadier print than one short word.
prints = [voice_print(np.concatenate([clip(str(n)) for n in range(a, a + 6)])) for a in range(101, 197, 12)]
serena = np.mean(prints, 0)
serena /= np.linalg.norm(serena)
report = {"spread": [round(float(p @ serena), 3) for p in prints], "shipped": {}, "takes": {}}


def rate_take(x):
    return {"emotion": feeling(x), "speaker": round(float(voice_print(x) @ serena), 3)}


for key in index:
    if not key.isdecimal():
        report["shipped"][key] = rate_take(clip(key))
for path in sorted(takes.rglob("*.wav")):
    x, sr = sf.read(path)
    assert sr == 24000
    report["takes"][path.stem] = rate_take(resample_poly(x, 2, 3))
out.write_text(json.dumps(report, indent=1), encoding="utf8")
print(len(report["takes"]), "takes rated")
