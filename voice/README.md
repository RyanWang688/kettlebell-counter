# Mandarin coach · Serena

The app uses audio/zh.mp3 and audio/zh.json. Every number from 1 through 500
plays from a single intact recording, including 两百 for 200. The 24 spoken
cues include conversational variants of the on-screen instructions.
The speaker is Serena from [Qwen3-TTS-12Hz-1.7B-CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice).
The model was used for inference with style instructions. No Serena weights
were trained. Earlier Kokoro and 0.6B assets are historical references only.

## Rebuild

Use Python 3.12, Node, CUDA PyTorch 2.7.1 with matching torchaudio, qwen-tts
0.1.1, cn2an, numpy, scipy, soundfile 0.14, pyloudnorm, praat-parselmouth
and sherpa-onnx 2.0.4. Put the complete Qwen model in scratch/model and
extract sherpa-onnx-paraformer-zh-int8-2025-10-07 under scratch.

```sh
python serena.py scratch
python master_zh.py scratch
python check_serena.py scratch mp3
python export_zh.py scratch ../listening
node --test voice.test.mjs
```

Serena recorded the opening in overlapping sequences. Counts 10–14 come from a single 8–14 take and 15–24 come from the same 15–24 take.
The 174 selected counts and two recorded rewards are stored in continuous.flac with sample offsets
and lengths in continuous.json. These take priority over the individual
readings. Cuts are between whole numbers only. The MP3 index controls
single-count playback during training. Continuous preview plays the same
MP3 in one pass, with the audio clock driving the displayed number. The
initial beat is 680 ms and lengthens as more syllables are needed.

voice/takes.json contains the rendering batches. voice/serena.json records
the selected take and transcript for each key. GPU results can vary. Listen
again to any rebuilt pack before shipping. Mastering adjusts timing on
outliers by overlap-add and measures the decoded MP3 with a 200 ms loudness
block. Each audio/checks.json entry lists duration (s), loudness (LUFS),
peak (dBFS), pitch percentiles 5/50/95 (Hz) and longest internal low-level
gap (ms).

The local Paraformer check first transcribes isolated clips. If a numeral
is ambiguous, it retries it between two other counts and requires an exact
transcript of the entire sequence. Context retries are flagged in the report.
On this build all 500 counts matched. Of 24 coaching cues, 20 matched exactly.
The three framing cues (hip, torso, limited) and the 50-rep reward were reviewed by ear. The recognizer wrote 宽关节 for 髋关节 and 伊力 for 毅力.

The 50th and 100th counts use their own encouragement in Mandarin, including
when they are also the target or halfway mark. A milestone waits for the
current phrase to finish and takes precedence over ordinary pending counts.
A final goal supersedes any reward that has not yet started.
