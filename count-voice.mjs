// Finish the active utterance and keep only the latest unspoken rep.
// A goal owns the next slot, even while the pack is still decoding.
export class CountVoice {
  constructor(audio) {
    this.audio = audio;
    this.clear();
  }

  announce(keys, language, kind = 'count', onStart) {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    const request = { keys, language, kind, onStart, queuedAt: this.audio.context?.currentTime };
    if (kind === 'milestone') {
      this.reward = request;
      this.pending = null;
    } else {
      if (kind === 'goal') this.reward = null;
      this.pending = request;
    }
    this.flush();
  }

  flush() {
    const next = this.reward || this.pending;
    if (!next || this.waiting) return;
    const { language, kind, onStart, queuedAt } = next;
    // A delayed count takes precedence over optional encouragement. Do not
    // cascade a long 50/100 reward into a late last-rep reminder.
    const late = this.audio.context?.currentTime - queuedAt > .25;
    const keys = late && kind === 'count' && ['final','halfway','eggSteady','eggFirst'].includes(next.keys[1])
      ? next.keys.slice(0, 1) : next.keys;
    const pack = this.audio.packs.get(language);
    const barrier = this.audio.finished || (!pack?.buffer && !pack?.failed && pack?.ready);
    if (barrier) {
      this.waiting = barrier;
      barrier.then(() => {
        if (this.waiting !== barrier) return;
        this.waiting = null;
        this.flush();
      });
      return;
    }
    if (this.reward) this.reward = null;
    else this.pending = null;
    if (this.audio.announce(keys, language, kind)) onStart?.();
    if (this.pending) this.flush();
  }

  clear() {
    this.reward = null;
    this.waiting = null;
    this.pending = null;
  }
}
