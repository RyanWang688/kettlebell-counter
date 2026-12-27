// Whatever is being said is finished first. Reps made meanwhile are not read
// out afterwards: counting resumes with the rep the user is really on.
// A goal owns the next slot, even while the pack is still decoding.

// A number that had to wait this long (seconds) behind other speech is over, so
// the next rep speaks instead. If none follows, the user has paused and hears
// where they stand. A slow phone's late numbers did not wait and are still said.
const stale = .3;
const paused = 1.8;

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
    clearTimeout(this.holding);
    this.reward = null;
    this.active = null;
    this.waiting = null;
    this.spoken = null;
    if (this.pending) {
      this.pending.interrupted = true;
      this.pending.forecast = false;
      this.pending.wallTime = undefined;
    }
    if (audio.finished) audio.cancelVoice();
  }

  // Speak a number for a rep that is about to reach the top. The later
  // announce() for that rep adds only what follows the number.
  anticipate(key, language, wallTime) {
    if (language === 'off' || this.reward || this.pending?.kind === 'goal' ||
        this.audio.context?.state !== 'running') return false;
    this.spoken = null;
    this.pending = { keys: [key], language, kind: 'count', wallTime, forecast: true,
      queuedAt: this.audio.context.currentTime, requestedAt: performance.now() };
    this.flush();
    return true;
  }

  // The rep was not completed. Withdraw its number unless it is already heard.
  retract() {
    if (this.pending?.forecast) this.pending = null;
    if (this.spoken && this.audio.voiceIsAhead && this.active?.finished === this.audio.finished) {
      this.audio.cancelVoice();
      this.active = null;
    }
    this.spoken = null;
  }

  announce(keys, language, kind = 'count', onStart) {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    const spoken = this.spoken;
    this.spoken = null;
    if (spoken && spoken.key === keys[0] && spoken.language === language &&
        this.audio.context.state === 'running') {
      keys = keys.slice(1);
      if (!keys.length) {
        onStart?.();
        return;
      }
      if (this.audio.finished && this.active?.finished === this.audio.finished) {
        this.audio.announce(keys, language, kind, { lead: spoken.lead, append: true });
        this.active = { ...this.active, keys: [spoken.key, ...keys], kind };
        onStart?.();
        return;
      }
      const request = { keys, language, kind, onStart, lead: spoken.lead,
        queuedAt: this.audio.context.currentTime, requestedAt: performance.now() };
      if (kind === 'milestone') this.reward = request;
      else this.pending = request;
      this.flush();
      return;
    }
    const context = this.audio.context;
    const interrupted = context && context.state !== 'running';
    const request = { keys, language, kind, onStart, queuedAt: context?.currentTime,
      requestedAt: performance.now(), interrupted };
    // Its forecast is still waiting to be spoken: the rep was then, not now.
    if (!interrupted && this.pending?.forecast && this.pending.keys[0] === keys[0]) {
      const { queuedAt, requestedAt, wallTime, waited } = this.pending;
      Object.assign(request, { queuedAt, requestedAt, wallTime, waited });
    }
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
    clearTimeout(this.holding);
    const next = this.reward || this.pending;
    if (!next || this.waiting || this.audio.context?.state !== 'running') return;
    const { language, kind, onStart, queuedAt } = next;
    // Seconds since the rep. AudioContext.currentTime freezes when Bluetooth or the OS suspends output.
    const ahead = next.wallTime ? (next.wallTime - next.requestedAt) / 1000 : 0;
    const age = Math.max(this.audio.context.currentTime - queuedAt,
      (performance.now() - next.requestedAt) / 1000) - ahead;
    const late = !next.lead && (age > stale || next.interrupted);
    let { keys } = next;
    // Do not cascade a long phrase into a late reminder.
    if (late && kind === 'count' && ['final','eggSteady','eggFirst'].includes(keys[1])) keys = keys.slice(0, 1);
    // The praise still holds after another rep, but its number does not.
    if (next === this.reward && this.pending && !next.lead && keys.length > 1) keys = keys.slice(1);
    const loading = !next.unavailable && this.audio.loadingFor(keys, language);
    const barrier = loading || this.audio.finished;
    if (barrier) {
      this.waiting = barrier;
      barrier.then(available => {
        if (this.waiting !== barrier) return;
        this.waiting = null;
        if (!loading && this.pending) this.pending.waited = true;
        if (available === false && (this.reward || this.pending)) (this.reward || this.pending).unavailable = true;
        this.flush();
      });
      return;
    }
    if (kind === 'count' && next.waited && !next.lead && !next.interrupted && age > stale && age < paused) {
      this.holding = setTimeout(() => this.flush(), (paused - age) * 1000 + 20);
      return;
    }
    // Drop old, interrupted reps after one reference swing. Completion
    // stays available until playback or an explicit session reset.
    if (!(next.interrupted && kind !== 'goal' && age > 1.5)) {
      const started = this.audio.announce(keys, language, kind, {
        lead: next.lead,
        at: next.wallTime && this.audio.startFor(keys[0], language, next.wallTime)
      });
      // An optional phrase that no longer fits is dropped, not queued.
      if (!started && !next.lead) return;
      if (next.forecast) {
        this.spoken = { key: keys[0], language, lead: this.audio.finished ? this.audio.voiceUntil - this.audio.voiceStart : .2 };
      }
      this.active = { ...next, keys, finished: this.audio.finished, onStart: undefined };
      onStart?.();
    }
    if (this.reward) this.reward = null;
    else this.pending = null;
    if (this.pending) this.flush();
  }

  clear() {
    clearTimeout(this.holding);
    this.spoken = null;
    this.active = null;
    this.reward = null;
    this.waiting = null;
    this.pending = null;
  }
}
