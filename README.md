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
