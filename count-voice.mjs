// Keep one latest count so rapid reps never cut off a number or build a backlog.
export class CountVoice {
  constructor(audio) {
    this.audio = audio;
    this.timer = null;
  }

  announce(keys, language, kind = 'count') {
    if (language === 'off' || this.pending?.kind === 'goal') return;
    this.pending = { keys, language, kind };
    if (this.timer === null) this.flush();
  }

  flush() {
    this.timer = null;
    if (!this.pending) return;
    const { context, voiceUntil } = this.audio;
    if (context?.state === 'running' && voiceUntil > context.currentTime) {
      // Give live form and framing cues a chance to speak between numbers.
      const gap = this.pending.kind === 'goal' ? 25 : 105;
      this.timer = setTimeout(() => this.flush(), (voiceUntil - context.currentTime) * 1000 + gap);
      return;
    }
    const { keys, language, kind } = this.pending;
    this.pending = null;
    this.audio.announce(keys, language, kind);
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
