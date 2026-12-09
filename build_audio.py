"""Render two small, locally playable coach voice packs with Kokoro-82M."""

import json
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np
import torch
from kokoro import KModel, KPipeline

RATE = 24000
REPO = "hexgrad/Kokoro-82M"
CI_PHRASES = json.loads(sys.argv[1])
DESTINATION = Path(sys.argv[2])


def chinese_number(number):
    digits = "零一二三四五六七八九"
    if number < 10:
        return digits[number]
    tens, units = divmod(number, 10)
    return (digits[tens] if tens > 1 else "") + "十" + (digits[units] if units else "")


def english_number(number):
    first_twenty = (
        "zero one two three four five six seven eight nine ten eleven "
        "twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
    ).split()
    if number < 20:
        return first_twenty[number]
    tens, units = divmod(number, 10)
    return ["", "", "twenty", "thirty", "forty", "fifty"][tens] + (
        "-" + first_twenty[units] if units else ""
    )


def render_pack(language, lang_code, voice, localized_number, phrase_column, model):
    pipeline = KPipeline(lang_code=lang_code, repo_id=REPO, model=model)
    phrases = {str(n): localized_number(n) + ("。" if language == "zh" else ".") for n in range(1, 51)}
    phrases.update({key: pair[phrase_column] for key, pair in CI_PHRASES.items()})
    index = {}
    samples = 0
    guard = np.zeros(int(RATE * 0.11), dtype=np.int16)
    with tempfile.TemporaryDirectory() as directory:
        wav_file = Path(directory) / "voice.wav"
        with wave.open(str(wav_file), "wb") as wav:
            wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            for key, phrase in phrases.items():
                is_number = key.isdecimal()
                speed = 1.17 if is_number else 1.08
                segments = [result.audio.numpy() for result in pipeline(phrase, voice=voice, speed=speed)]
                audio = np.concatenate(segments)
                active = np.flatnonzero(np.abs(audio) > 0.009)
                if active.size == 0:
                    raise ValueError(f"Empty synthesis for {language}/{key}")
                audio = audio[max(0, active[0] - 720):active[-1] + 1920]
                rendered = np.int16(np.clip(audio * 0.78, -1, 1) * 32767)
                index[key] = [round(samples / RATE, 5), round(len(rendered) / RATE, 5)]
                wav.writeframes(rendered.tobytes() + guard.tobytes())
                samples += len(rendered) + len(guard)
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(wav_file), "-codec:a",
             "libmp3lame", "-b:a", "48k", str(DESTINATION / f"{language}.mp3")],
            check=True,
        )
    (DESTINATION / f"{language}.json").write_text(json.dumps(index), encoding="utf-8")
    print(f"{language}: {len(index)} rendered clips, {samples / RATE:.1f}s")


if __name__ == "__main__":
    DESTINATION.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(2)
    model = KModel(repo_id=REPO).to("cpu").eval()
    render_pack("zh", "z", "zf_xiaoxiao", chinese_number, 0, model)
    render_pack("en", "a", "af_heart", english_number, 1, model)
