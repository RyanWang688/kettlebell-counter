"""Even out pitch and brightness between readings of the same words.

Every count was generated on its own, so 三百 or 二十三 drifts between clips.
Repeated words should match: each hundreds prefix is pulled to the median of
its ~100 readings and each ending to the median of the same ending under other
hundreds. Tone contours are scaled as a whole, never flattened. Called by
balance_voice.py, so no extra generation of MP3 compression is involved.
"""
import numpy as np
import parselmouth as pm
from scipy.signal import butter, sosfiltfilt

RATE = 24000
MAX_SEMITONES = 3.0
MAX_SHELF_DB = 5.0
PASSES = 3


def pitch(x):
    track = pm.Sound(x, RATE).to_pitch(0.01, 110, 500)
    f = track.selected_array["frequency"]
    t = track.xs()
    return t[f > 0], 12 * np.log2(f[f > 0] / 264)


def brightness(x):
    power = abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    high = power[(f > 2000) & (f < 8000)].sum()
    return 10 * np.log10(high / power[(f > 100) & (f < 1000)].sum())


def describe(x):
    """Median pitch of the opening and of the ending, and brightness."""
    t, f = pitch(x)
    cut = t[0] + (t[-1] - t[0]) * np.array([0.38, 0.62])
    first, last = f[t <= cut[0]], f[t >= cut[1]]
    return np.array([np.median(first), np.median(last), brightness(x)]), t[0], t[-1]


def reshape(x, opening, ending, begin, end):
    """Scale pitch by a ratio gliding from the opening to the ending."""
    call = pm.praat.call
    manipulation = call(pm.Sound(x, RATE), "To Manipulation", 0.01, 110, 500)
    tier = call(manipulation, "Extract pitch tier")
    scaled = call("Create PitchTier", "scaled", 0, len(x) / RATE)
    for i in range(1, call(tier, "Get number of points") + 1):
        t = call(tier, "Get time from index", i)
        weight = np.clip(((t - begin) / max(end - begin, 0.05) - 0.3) / 0.4, 0, 1)
        shift = opening + (ending - opening) * weight
        call(scaled, "Add point", t, call(tier, "Get value at index", i) * 2 ** (shift / 12))
    call([scaled, manipulation], "Replace pitch tier")
    y = call(manipulation, "Get resynthesis (overlap-add)").values[0]
    return y[: len(x)].copy()


def clarity(x):
    values = pm.Sound(x, RATE).to_harmonicity_cc().values
    return values[values > -100].mean()


def shelf(x, db):
    high = sosfiltfilt(butter(2, 1900, "highpass", fs=RATE, output="sos"), x)
    return x + high * (10 ** (db / 20) - 1)


def groups(number):
    """Clips that share an opening, and clips that share an ending."""
    hundred, tail = divmod(number, 100)
    opening = f"h{hundred}" if hundred else f"t{tail // 10}" if tail > 19 else None
    ending = f"e{tail}" if tail > 10 else f"z{tail}" if tail and hundred else None
    return opening, ending


def targets(stats):
    """How far each clip is from the median of its two groups."""
    members = {}
    for number in stats:
        for column, name in enumerate(groups(number)):
            if name:
                members.setdefault((column, name), []).append(number)
    centre = {k: np.median([stats[n] for n in v], axis=0) for k, v in members.items()}
    result = {}
    for number, value in stats.items():
        opening, ending = groups(number)
        a = centre[0, opening][0] - value[0] if opening else None
        b = centre[1, ending][1] - value[1] if ending else None
        a, b = (b if a is None else a), (a if b is None else b)
        light = [centre[c, n][2] - value[2] for c, n in enumerate((opening, ending)) if n]
        result[number] = (a or 0.0, b or 0.0, float(np.mean(light)) if light else 0.0)
    return result


def even_out(clips):
    """clips: {number: samples}. Returns corrected copies of equal length."""
    total = {n: np.zeros(3) for n in clips}
    limit = np.array([MAX_SEMITONES, MAX_SEMITONES, MAX_SHELF_DB])
    current = dict(clips)
    for _ in range(PASSES):
        described = {n: describe(x) for n, x in current.items()}
        step = targets({n: d[0] for n, d in described.items()})
        for n, change in step.items():
            total[n] = np.clip(total[n] + change, -limit, limit)
            opening, ending, light = total[n]
            # Always restart from the source, so that passes do not add up.
            x = clips[n]
            if max(abs(opening), abs(ending)) > 0.35:
                # Resynthesis roughens a few readings. Ask less of those.
                for share in (1.0, 0.6, 0.3, 0.0):
                    y = reshape(x, share * opening, share * ending, *described[n][1:]) if share else x
                    if clarity(y) > clarity(x) - 1.5:
                        break
                x = y
            current[n] = shelf(x, light) if abs(light) > 0.7 else x
    return current
