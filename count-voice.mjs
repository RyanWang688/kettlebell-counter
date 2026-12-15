// Finish the active utterance and keep only the latest unspoken rep.
// A goal owns the next slot, even while the pack is still decoding.
export class CountVoice {
  constructor(audio) {
    this.audio = audio;
    this.clear();
  }

  announce(keys, language, kind = 'count', onStart) {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    const request = { keys, language, kind, onStart };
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
    const { keys, language, kind, onStart } = next;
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
