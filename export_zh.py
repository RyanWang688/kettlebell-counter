"""Export an offline player and individually named speech clips."""

import base64
import json
import shutil
import sys
import zipfile
from pathlib import Path

import numpy as np
import soundfile as sf

root = Path(sys.argv[1])
dest = Path(sys.argv[2])
dest.mkdir(exist_ok=True, parents=True)
lines = json.loads((root / "lines.json").read_text(encoding="utf8"))
index = json.loads(Path("audio/zh.json").read_text())
assert list(lines) == list(index)
page = Path("voice/listen.template.html").read_text(encoding="utf8")
page = page.replace("__INDEX__", json.dumps(index)).replace(
    "__LINES__", json.dumps(lines)
)
page = page.replace(
    "__DATA__", base64.b64encode(Path("audio/zh.mp3").read_bytes()).decode()
)
(dest / "listen.html").write_text(page, encoding="utf8")
with zipfile.ZipFile(dest / "zh-524.zip", "w", compression=zipfile.ZIP_DEFLATED) as z:
    for k, t in lines.items():
        name = f"counts/{int(k):03}" if k.isdigit() else f"coach/{k}"
        z.write(root / "clean" / (k + ".wav"), name + "-" + t.rstrip("。") + ".wav")


def playlist(name, keys):
    a = []
    keys = list(map(str, keys))
    for i, k in enumerate(keys):
        x, _ = sf.read(root / "clean" / (str(k) + ".wav"))
        following = keys[i + 1] if i + 1 < len(keys) else None
        gap = 0.36
        if (
            following
            and k.isdigit()
            and following.isdigit()
            and int(following) == int(k) + 1
        ):
            gap = index[following][0] - index[k][0] - index[k][1]
        a.extend([x, np.zeros(round(gap * 24000))])
    sf.write(
        dest / (name + ".mp3"),
        np.concatenate(a),
        24000,
        bitrate_mode="CONSTANT",
        compression_level=0.45,
    )


playlist(
    "sample",
    [
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
        9,
        10,
        11,
        14,
        39,
        40,
        41,
        44,
        49,
        50,
        51,
        99,
        100,
        101,
        110,
        111,
        123,
        199,
        200,
        201,
        250,
        "halfway",
        299,
        300,
        301,
        404,
        444,
        498,
        499,
        "final",
        500,
        "done",
    ],
)
shutil.copyfile("audio/zh.mp3", dest / "all.mp3")
playlist("opening", range(1, 31))
playlist("transition", range(8, 27))
playlist("coach", list(lines)[500:])
playlist("milestones", [50, "fifty", 100, "hundred"])
