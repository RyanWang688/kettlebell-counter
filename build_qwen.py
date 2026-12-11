"""Generate and validate the Mandarin coach pack from an Apache-licensed voice model."""

import json
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np
import torch
from qwen_tts import Qwen3TTSModel

MODEL = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
NATURAL_MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
NATURAL_COUNTS = (100, 101, 104, 110, 123, 150, 199, 200, 250, 300, 400, 499, 500)
SPEAKER = "Serena"
COACH_STYLE = "像一位有活力、带笑意的健身教练。声音明亮亲切，轻快可爱，像自然说话。咬字清楚，语速利落，音高自然，不喊、不装幼、不拖尾音。"
PLAYFUL_LINES = {
    "eggFirst": "第一下，稳稳开场！",
    "eggSteady": "节奏连上啦，稳稳的！",
    "hinge": "后摆时，髋往后坐一点。",
    "low": "再抬一点，到胸口就好。",
    "overhead": "收一点，摆到胸口就好。",
    "finish": "前摆到顶，站直一点。",
    "halfway": "已经过半啦，稳住节奏！",
    "final": "最后一下，加油！",
    "done": "完成啦，干得漂亮！",
    "body": "来，侧身站到画面中央。",
    "shoulder": "露出一侧肩膀就好。",
    "hip": "镜头往下一点，让我看到髋部。",
    "torso": "侧过身，让肩和髋都入镜。",
    "distance": "再靠近镜头一点点。",
    "wrist": "让一只手腕从头到尾都留在画面里。",
    "angle": "侧过来一点，让我看看。",
    "limited": "把肩、髋和手腕都留在画面里。",
    "ready": "我看清啦，可以继续！",
    "fast": "慢一点，控制下放。",
    "slow": "跟上节奏，让动作连起来。",
    "signal": "画面卡了一下，我在重新找你。",
    "retry": "先停一下，检查设备后再试试。"
}


def chinese_number(number):
    digits = "零一二三四五六七八九"
    if number < 10:
        return digits[number]
    if number >= 100:
        hundreds, rest = divmod(number, 100)
        prefix = digits[hundreds] + "百"
        if rest == 0:
            return prefix
        if rest < 10:
            return prefix + "零" + digits[rest]
        return prefix + ("一" if rest < 20 else "") + chinese_number(rest)
    tens, units = divmod(number, 10)
    return (digits[tens] if tens > 1 else "") + "十" + (digits[units] if units else "")


def load_model(model_id):
    torch.manual_seed(13)
    torch.set_num_threads(4)
    return Qwen3TTSModel.from_pretrained(
        model_id, device_map="cpu", dtype=torch.float32, attn_implementation="sdpa"
    )


def render(model, phrases, destination, stem, natural=False, batch_size=8):
    destination.mkdir(parents=True, exist_ok=True)
    index = {}
    offset = 0
    with tempfile.TemporaryDirectory() as temporary:
        samples_file = Path(temporary) / "speech.wav"
        with wave.open(str(samples_file), "wb") as output:
            output.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
            for start in range(0, len(phrases), batch_size):
                batch = phrases[start:start + batch_size]
                delivery = [
                    COACH_STYLE + ("只念这段数字，简短清楚。" if key.isdecimal()
                                   or key in ("zero", "tenPrefix") else "用鼓励的口吻说完这句话。")
                    for key, _ in batch
                ] if natural else None
                waves, sample_rate = model.generate_custom_voice(
                    text=[phrase for _, phrase in batch], language="Chinese", speaker=SPEAKER,
                    instruct=delivery, max_new_tokens=112 if natural else 96
                )
                if sample_rate != 24000 or len(waves) != len(batch):
                    raise ValueError("Unexpected Mandarin output format")
                for (key, _), samples in zip(batch, waves):
                    samples = np.asarray(samples).reshape(-1)
                    if not np.isfinite(samples).all():
                        raise ValueError(f"Invalid samples for {key}")
                    active = np.flatnonzero(np.abs(samples) > 0.006)
                    if active.size == 0:
                        raise ValueError(f"No speech for {key}")
                    clip = samples[max(0, active[0] - 480):active[-1] + (960 if natural else 1441)].copy()
                    duration = len(clip) / sample_rate
                    if duration < 0.15 or duration > (3.0 if key.isdecimal() else 6.9):
                        raise ValueError(f"Unexpected duration for {key}: {duration:.2f}s")
                    peak = np.max(np.abs(clip))
                    gain = min(2.4, .78 / peak)
                    if natural:
                        rms = np.sqrt(np.mean(np.square(samples[active])))
                        gain = min(gain, .16 / rms)
                        fade = min(120, len(clip) // 2)
                        clip[:fade] *= np.linspace(0, 1, fade)
                        clip[-fade:] *= np.linspace(1, 0, fade)
                    pcm = np.int16(np.clip(clip * gain, -1, 1) * 32767)
                    index[key] = [round(offset / sample_rate, 5), round(duration, 5)]
                    pause = int(sample_rate * .12)
                    output.writeframes(pcm.tobytes() + bytes(pause * 2))
                    offset += len(clip) + pause
                print(f"Verified {len(index)} Mandarin clips", flush=True)
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(samples_file), "-codec:a",
             "libmp3lame", "-b:a", "64k", str(destination / f"{stem}.mp3")], check=True
        )
    (destination / f"{stem}.json").write_text(json.dumps(index), encoding="utf-8")
    print(f"{stem}: {len(index)} clips, {offset / 24000:.1f}s", flush=True)


if __name__ == "__main__":
    numbers = [(str(number), chinese_number(number) + "！") for number in range(1, 51)]
    cues = [(key, pair[0]) for key, pair in json.loads(sys.argv[1]).items()]
    guidance_only = "--guidance" in sys.argv[3:]
    natural = "--natural" in sys.argv[3:]
    destination = Path(sys.argv[2])
    model_id = NATURAL_MODEL if natural else MODEL
    model = load_model(model_id)
    print(f"{model_id}, {SPEAKER}", flush=True)
    if natural:
        baseline = [(key, value[:-1] + "。") for key, value in numbers]
        phrases = {key: PLAYFUL_LINES.get(key, line) for key, line in cues}
        for number in NATURAL_COUNTS:
            phrases[str(number)] = chinese_number(number) + "。"
        render(model, baseline, destination, "zh", natural=True)
        render(model, list(phrases.items()), destination, "zh-guide", natural=True, batch_size=4)
    else:
        render(model, cues if guidance_only else numbers + cues, destination,
               "zh-guide" if guidance_only else "zh")
