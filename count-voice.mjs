// Finish the active utterance and keep only the latest unspoken rep.
// A goal owns the next slot, even while the pack is still decoding.
export class CountVoice {
  constructor(audio) {
    this.audio = audio;
    this.clear();
  }

  announce(keys, language, kind = 'count', onStart) {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    this.pending = { keys, language, kind, onStart };
    this.flush();
  }

  flush() {
    if (!this.pending || this.waiting) return;
    const { keys, language, kind, onStart } = this.pending;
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
    this.pending = null;
    if (this.audio.announce(keys, language, kind)) onStart?.();
  }

  clear() {
    this.waiting = null;
    this.pending = null;
  }
}
