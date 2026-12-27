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

## Expressive phrases

The coaching phrases are acted, not read: praise is thrilled, the last rep is a
push, corrections are warm and a too fast pace is a concerned warning.

1. render_phrases.py renders 12 takes per phrase with the same model and
   speaker as the counts. The workflow "Render Mandarin coach voice" runs it on
   free CPU runners and rates every take with score_phrases.py: emotion from
   emotion2vec+ and voice-print similarity to the shipped counts.
2. choose_phrases.py TAKES ASR_MODEL keeps takes that a speech recogniser hears
   word for word, that still sound like Serena and that fit between reps. The
   most lively one wins: pitch movement, lift and the intended feeling. A flat
   reading can be classified as happy, so the emotion label alone is not used.
3. The winners are in voice/phrases.flac, listed in voice/phrases.json. Phrases
   that are not listed there keep their earlier reading.

## Release pack

`audio/zh.mp3` is built from the audio directory of f374a52 in a single
encoding pass. Use a clean copy of that directory as INPUT:

```sh
python balance_voice.py INPUT OUTPUT
python measure_attacks.py audio
node --test voice.test.mjs
```

consistent_voice.py pulls readings of the same words to one pitch and one
brightness. The last three columns of audio/checks.json hold the opening and
ending pitch (semitones from 264 Hz) and the brightness (dB). voice.test.mjs
fails if they drift apart again. After a rebuild, update the pack and attack
versions in sound.mjs.

audio/attacks.json lists when the beat of each clip is heard (ms). 三百 starts
with a long consonant, 一百 does not, so equal start times sound uneven.

split_voice.mjs cuts the pack into parts of 50 counts at MP3 frame boundaries,
without re-encoding. CI publishes the parts. The site loads the phrases and the
first 50 counts, then the rest of the goal while the set is running.
