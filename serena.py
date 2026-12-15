"""Local Serena renderer. Load the model once for successive review batches."""

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import soundfile as sf
import torch
from cn2an import an2cn
from qwen_tts import Qwen3TTSModel

root = Path(sys.argv[1])
torch.set_num_threads(4)
model = Qwen3TTSModel.from_pretrained(
    str(root / "model"),
    device_map="cuda:0",
    dtype=torch.bfloat16,
    attn_implementation="sdpa",
)
# Decode in small groups to keep peak GPU memory bounded on laptop GPUs.
decode = model.model.speech_tokenizer.decode


def decode_small(items):
    result = []
    for i in range(0, len(items), 3):
        wavs, rate = decode(items[i : i + 3])
        result.extend(wavs)
    return result, rate


model.model.speech_tokenizer.decode = decode_small
print("loaded")


def run(job):
    torch.manual_seed(job.get("seed", 42))
    cues = json.loads(
        subprocess.check_output(
            [
                "node",
                "--input-type=module",
                "-e",
                "import {cues,guidance} from './sound.mjs'; console.log(JSON.stringify({...cues,...guidance}))",
            ]
        )
    )
    lines = {str(i): an2cn(i).replace("二百", "两百") for i in range(1, 501)}
    lines.update({k: v[0] for k, v in cues.items()})
    dest = root / job.get("folder", "raw")
    dest.mkdir(exist_ok=True)
    (root / "lines.json").write_text(
        json.dumps(lines, ensure_ascii=False), encoding="utf8"
    )
    lines.update(job.get("override", {}))
    keys = list(map(str, job.get("keys", range(1, 501))))
    batch = job.get("batch", 12)
    for j in range(0, len(keys), batch):
        group = keys[j : j + batch]
        texts = [
            job.get("lead", "") + lines[k] + job.get("end", "！")
            if k.isdigit()
            else lines[k]
            for k in group
        ]
        style = job.get(
            "style",
            "年轻的女健身教练，带着微笑，声音明亮有活力，亲切地带学员一起运动。用标准普通话清晰自然地报数，节奏轻快利落，语气坚定，有鼓励感，不喊叫。",
        )
        torch.cuda.empty_cache()
        t = time.monotonic()
        waves, s = model.generate_custom_voice(
            text=texts,
            speaker="Serena",
            language="Chinese",
            instruct=style,
            max_new_tokens=job.get("limit", 56),
            temperature=job.get("temp", 0.5),
            subtalker_temperature=job.get("sub", 0.48),
            do_sample=job.get("sample", True),
            subtalker_dosample=job.get("sample", True),
            top_k=25,
            repetition_penalty=1.05,
        )
        assert len(waves) == len(group) and s == 24000
        for k, w in zip(group, waves):
            sf.write(dest / (k + ".wav"), w, s, subtype="FLOAT")
        print(
            group[0],
            group[-1],
            round(time.monotonic() - t, 1),
            [round(len(w) / s, 2) for w in waves],
        )


for job in json.loads(Path("voice/takes.json").read_text(encoding="utf8")):
    run(job)
selected = json.loads(Path("voice/serena.json").read_text(encoding="utf8"))
(root / "raw").mkdir(exist_ok=True)
# Preserve reviewed in-context readings, including the whole first ten.
continuous, rate = sf.read("voice/continuous.flac")
spans = json.loads(Path("voice/continuous.json").read_text())
assert rate == 24000
for key, (folder, text) in selected.items():
    if key in spans:
        start, length = spans[key]
        sf.write(
            root / "raw" / (key + ".wav"),
            continuous[start : start + length],
            rate,
            subtype="FLOAT",
        )
        continue
    shutil.copyfile(root / folder / (key + ".wav"), root / "raw" / (key + ".wav"))
(root / "lines.json").write_text(
    json.dumps({k: v[1] for k, v in selected.items()}, ensure_ascii=False),
    encoding="utf8",
)
