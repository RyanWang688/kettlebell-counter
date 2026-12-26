// Finish the active utterance and keep only the latest unspoken rep.
// A goal owns the next slot, even while the pack is still decoding.
export class CountVoice {
  constructor(audio) {
    this.audio = audio;
    this.clear();
    audio.onPlaybackState = state => {
      if (state === 'running') this.flush();
      else this.interrupt();
    };
  }

  interrupt() {
    const audio = this.audio;
    const active = audio.finished && this.active?.finished === audio.finished && this.active;
    const latest = this.pending || this.reward || active;
    // A source that has already pronounced its number may still be playing
    // a reward. Don't repeat the number just because the output changed.
    if (latest && latest === active && audio.context.currentTime >= audio.numberEnd) {
      this.pending = active.kind === 'goal' && active.keys.length > 1
        ? { ...active, keys: active.keys.slice(1) } : null;
    } else {
      this.pending = latest || null;
    }
    this.reward = null;
    this.active = null;
    this.waiting = null;
    if (this.pending) this.pending.interrupted = true;
    if (audio.finished) audio.cancelVoice();
  }

  announce(keys, language, kind = 'count', onStart) {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    const context = this.audio.context;
    const interrupted = context && context.state !== 'running';
    const request = { keys, language, kind, onStart, queuedAt: context?.currentTime,
      requestedAt: performance.now(), interrupted };
    if (interrupted) {
      this.reward = null;
      this.pending = request;
      return;
    }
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
    if (!next || this.waiting || this.audio.context?.state !== 'running') return;
    const { language, kind, onStart, queuedAt } = next;
    // A delayed count takes precedence over optional encouragement. Do not
    // cascade a long 50/100 reward into a late last-rep reminder.
    // AudioContext.currentTime freezes when Bluetooth or the OS suspends output.
    const age = Math.max(this.audio.context.currentTime - queuedAt,
      (performance.now() - next.requestedAt) / 1000);
    const late = age > .25 || next.interrupted;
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
    // Drop old, interrupted reps after one reference swing. Completion
    // stays available until playback or an explicit session reset.
    if (!(next.interrupted && kind !== 'goal' && age > 1.5)) {
      if (!this.audio.announce(keys, language, kind)) return;
      this.active = { ...next, keys, finished: this.audio.finished, onStart: undefined };
      onStart?.();
    }
    if (this.reward) this.reward = null;
    else this.pending = null;
    if (this.pending) this.flush();
  }

  clear() {
    this.active = null;
    this.reward = null;
    this.waiting = null;
    this.pending = null;
  }
}
