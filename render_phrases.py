"""Render expressive takes of the Mandarin coaching phrases.

python render_phrases.py OUT [PART PARTS]

Same speaker and model as the counts (Qwen3-TTS 1.7B, Serena, Apache-2.0). Each
phrase gets a feeling that fits its moment, several takes, and is then chosen
by score_phrases.py. Runs on a CPU, see .github/workflows/mandarin-voice.yml.
"""

import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

BASE = "年轻的女健身教练，标准普通话，咬字清楚，声音自然，像真人在现场说话。"
FEELINGS = {
    "triumph": [
        "非常激动、开心又自豪，学员刚刚完成了目标，发自内心地欢呼祝贺，笑着说，语调大幅上扬，重音有力。",
        "惊喜又兴奋，带着大大的笑容热情夸奖学员，情绪饱满，尾音明亮。",
    ],
    "push": [
        "充满激情地给学员加油打气，斗志昂扬，语气有力、有感染力，越说越有劲。",
        "热血、兴奋、坚定，像比赛最后关头在旁边大声鼓劲，但不嘶喊。",
    ],
    "delight": [
        "开心地笑着夸奖学员，轻快俏皮，语调活泼上扬。",
        "惊喜又欣慰，热情洋溢，带着笑意，声音明亮。",
    ],
    "care": [
        "亲切关心地提醒学员，温暖、耐心、有精神，带着微笑，语调有起伏。",
        "像朋友一样热心指导，语气轻快、真诚，重点词加重。",
    ],
    "alert": [
        "略带紧张和关切地提醒学员注意安全，语气认真、果断，但仍然温暖。",
        "着急又关心，马上提醒学员，重点词加重，语速利落。",
    ],
}
PHRASES = {
    "eggFirst": ("第一下，稳稳开场！", "delight"),
    "eggSteady": ("节奏连上啦，稳稳的！", "delight"),
    "halfway": ("已经过半了，稳住节奏！", "push"),
    "final": ("最后一次，加油！", "push"),
    "done": ("完成啦，干得漂亮！", "triumph"),
    "fifty": ("好样的，真有毅力！", "triumph"),
    "hundred": ("太棒了，真了不起！", "triumph"),
    "ready": ("看清了，继续吧！", "delight"),
    "hinge": ("往后摆的时候，臀部再往后坐一点。", "care"),
    "low": ("前摆高度偏低，双手摆到胸前。", "care"),
    "overhead": ("摆动有点高，到胸口就好。", "care"),
    "finish": ("前摆时把身体站直。", "care"),
    "slow": ("节奏偏慢，让摆动连贯些。", "care"),
    "fast": ("节奏太快，控制下放。", "alert"),
    "body": ("来，侧身站到画面中央。", "care"),
    "shoulder": ("请露出一侧肩膀。", "care"),
    "hip": ("镜头往下一点，让我看清你的髋关节。", "care"),
    "torso": ("侧过身，让肩膀和髋关节都入镜。", "care"),
    "distance": ("请向镜头靠近一点。", "care"),
    "wrist": ("摆动时，手腕要留在画面里。", "care"),
    "angle": ("请转到侧面。", "care"),
    "limited": ("肩膀、髋关节和手腕，都要留在画面里。", "care"),
    "signal": ("画面暂未更新，正在恢复识别。", "care"),
    "retry": ("先停一下，检查设备后再试一次。", "alert"),
}
TAKES = [(style, temperature, seed) for style in (0, 1) for temperature in (0.7, 0.95) for seed in (11, 23, 47)]


def main():
    import torch
    from qwen_tts import Qwen3TTSModel

    out = Path(sys.argv[1])
    part, parts = (int(v) for v in sys.argv[2:4]) if len(sys.argv) > 2 else (0, 1)
    out.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(4)
    model = Qwen3TTSModel.from_pretrained(
        "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", device_map="cpu", dtype=torch.float32, attn_implementation="sdpa"
    )
    # Every phrase gets its first takes before any gets its last.
    for style, temperature, seed in TAKES:
        for key in list(PHRASES)[part::parts]:
            text, feeling = PHRASES[key]
            started = time.monotonic()
            torch.manual_seed(seed)
            waves, rate = model.generate_custom_voice(
                text=[text], speaker="Serena", language="Chinese", instruct=BASE + FEELINGS[feeling][style],
                max_new_tokens=80, do_sample=True, subtalker_dosample=True, temperature=temperature,
                subtalker_temperature=temperature, top_k=50, repetition_penalty=1.05,
            )
            wave = np.asarray(waves[0]).reshape(-1)
            assert rate == 24000 and np.isfinite(wave).all()
            name = f"{key}-{style}-{round(temperature * 100)}-{seed}.wav"
            sf.write(out / name, wave * min(1, 0.95 / max(abs(wave).max(), 1e-6)), rate, subtype="PCM_16")
            print(name, f"{len(wave) / rate:.2f}s in {time.monotonic() - started:.0f}s", flush=True)


if __name__ == "__main__":
    main()
