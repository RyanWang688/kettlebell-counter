import json
import subprocess
import sys
from pathlib import Path

import soundfile as sf
import torch
from cn2an import an2cn
from kokoro import KModel
from misaki.zh import ZHG2P

root = Path(sys.argv[1])
out = root / "raw"
out.mkdir(exist_ok=True)
torch.set_num_threads(4)
torch.manual_seed(42)
m = KModel(
    repo_id="hexgrad/Kokoro-82M-v1.1-zh",
    config=str(root / "config.json"),
    model=str(root / "kokoro-v1_1-zh.pth"),
).eval()
style = torch.load(root / "zf_001.pt", weights_only=True)[18]
print("loaded", style.shape)
g = ZHG2P(version="1.1")
lines = {str(n): an2cn(n).replace("二百", "两百") + "。" for n in range(1, 501)}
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
lines.update({k: v[0].replace("！", "。") for k, v in cues.items()})
phones = {}
for k, t in lines.items():
    p = g(t)[0]
    if k.isdigit():
        p = p.replace("/", "").replace(" ", "")
        assert sum(c in "12345" for c in p) == len(t) - 1, (k, p)
    assert set(p) <= m.vocab.keys(), (k, p)
    # Consistent yi before bai and third-tone sandhi before wu/jiu.
    p = p.replace("ㄧ1ㄅㄞ3", "ㄧ4ㄅㄞ3")
    for onset in ("ㄨ3", "ㄐ又3"):
        p = p.replace("ㄅㄞ3" + onset, "ㄅㄞ2" + onset)
    if t.startswith("两百"):
        p = "ㄌ阳2" + p[3:]
    phones[k] = p
(root / "lines.json").write_text(json.dumps(lines, ensure_ascii=False), encoding="utf8")
(root / "phones.json").write_text(
    json.dumps(phones, ensure_ascii=False), encoding="utf8"
)
print(list(phones.items())[:15])
# Regularized adaptation of Kokoro's duration projection on 50 indexed examples.
ref = json.loads(Path("voice/zh.json").read_text())
head = m.predictor.duration_proj
features = []
targets = []
with torch.no_grad():
    for n in range(1, 51):
        p = phones[str(n)]
        ids = torch.tensor([[0, *map(m.vocab.get, p), 0]])
        mask = ids == -1
        encoded = m.bert_encoder(m.bert(ids, attention_mask=(~mask).int())).transpose(
            -1, -2
        )
        d = m.predictor.text_encoder(
            encoded, style[:, 128:], torch.tensor([ids.size(1)]), mask
        )
        h = m.predictor.lstm(d)[0][0, 1:-2]
        features.append(h)
        targets.append(ref[str(n)][1] - 0.09)
X = torch.cat(features)
idx = torch.arange(50).repeat_interleave(torch.tensor(list(map(len, features))))
original = head(X).detach()
base = torch.zeros(50).index_add(0, idx, original.sigmoid().sum(-1)) / 40
# Keep natural Mandarin timing, downweight unusually short or long references.
target = 0.6 * base + 0.4 * torch.tensor(targets).clamp(0.8 * base, 1.15 * base)
opt = torch.optim.AdamW(head.parameters(), lr=0.00025)
for step in range(81):
    pred = head(X)
    duration = torch.zeros(50).index_add(0, idx, pred.sigmoid().sum(-1)) / 40
    loss = ((duration - target) ** 2).mean() + 0.003 * ((pred - original) ** 2).mean()
    if step in (0, 80):
        print(step, loss.item(), base.mean().item(), duration.mean().item())
    opt.zero_grad()
    loss.backward()
    opt.step()
torch.save(head.state_dict(), "voice/count-duration.pt")
with torch.inference_mode():
    for i, k in enumerate(phones):
        if len(sys.argv) > 2 and k not in sys.argv[2:]:
            continue
        a = m(phones[k], style, speed=1.06 if k.isdigit() else 1.04).numpy()
        sf.write(out / (k + ".wav"), a, 24000, subtype="FLOAT")
        if i < 26 or i % 25 == 0:
            print(i, k, len(a) / 24000, abs(a).max())
