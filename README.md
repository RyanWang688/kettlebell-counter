# kettlebell-counter
Camera-based kettlebell swing counter with audible rep counts

## How a rep is spoken on time

SwingCoach forecasts the top of a swing as soon as the backswing, the upright
finish and the height are visible. The number is scheduled so that its beat is
heard at the top, allowing for the output delay. Only the confirmed way down
changes the count. A rejected swing withdraws its number, or the next valid rep
repeats it if it was already heard.

Add `?pose=gpu` or `?pose=cpu` to the address to compare recognition speed on a
phone. The summary then shows milliseconds per frame and the output delay.

Praise, reminders and advice are always finished. Reps made meanwhile are not
read out afterwards: the voice resumes on the beat with the rep the user is
really on. After a pause it says the last count.

## Training music

Three original loops: power (力量), drive (冲刺) and focus (专注). They are
composed and synthesised by `render_music.py`, without samples or third-party
recordings, so there is no outside licence to clear:

```sh
python render_music.py audio
```

After a rebuild, update the file versions in `sound.mjs` (first 8 characters of
each SHA-256).
