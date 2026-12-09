export const cues = {
  hinge: ['后摆时把髋部向后送。', 'Send your hips back on the backswing.'],
  low: ['前摆高度偏低，双手摆到胸前。', 'Bring your hands up to chest height.'],
  overhead: ['前摆偏高，在胸肩高度收住。', 'Keep the swing around chest to shoulder height.'],
  finish: ['前摆时把身体站直。', 'Stand tall at the top of the swing.'],
  halfway: ['过半了，稳住节奏！', 'Halfway there. Keep that rhythm!'],
  final: ['最后一次，加油！', 'One more. You’ve got this!'],
  done: ['目标达成，干得漂亮！', 'Target reached. Great work!']
};

const interval = 60 / 108 / 2;
const bassLine = [55, 55, 65.41, 49];

export class TrainingAudio {
  constructor(report) {
    this.report = report;
    this.packs = new Map();
    this.playing = new Set();
  }

  unlock(language) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!this.context) {
      this.context = new Audio();
      this.music = this.context.createGain();
      this.music.gain.value = 0;
      this.music.connect(this.context.destination);
    }
    void this.context.resume().catch(() => {});
    if (language === 'zh' || language === 'en') return this.loadPack(language);
  }

  loadPack(language) {
    if (this.packs.has(language)) return this.packs.get(language).ready;
    const entry = {};
    this.packs.set(language, entry);
    entry.ready = Promise.all([
      fetch(`./audio/${language}.json`).then((response) => {
        if (!response.ok) throw new Error('Missing voice index');
        return response.json();
      }),
      fetch(`./audio/${language}.mp3`).then((response) => {
        if (!response.ok) throw new Error('Missing voice audio');
        return response.arrayBuffer();
      }).then((buffer) => this.context.decodeAudioData(buffer))
    ]).then(([index, buffer]) => {
      entry.index = index;
      entry.buffer = buffer;
      this.report('');
    }).catch(() => {
      entry.failed = true;
      this.report('教练语音暂不可用，已启用提示音。');
    });
    return entry.ready;
  }

  tone(frequency, endFrequency, time, duration, volume, destination, waveform = 'sine') {
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(frequency, time);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, time + duration);
    gain.gain.setValueAtTime(.001, time);
    gain.gain.exponentialRampToValueAtTime(volume, time + .012);
    gain.gain.exponentialRampToValueAtTime(.001, time + duration);
    oscillator.connect(gain).connect(destination);
    oscillator.start(time);
    oscillator.stop(time + duration);
  }

  setMusic(enabled, volume) {
    if (!this.context) return;
    this.musicVolume = enabled ? volume : 0;
    this.music.gain.setTargetAtTime(this.musicVolume, this.context.currentTime, .055);
    if (!enabled) {
      clearInterval(this.timer);
      this.timer = null;
    } else if (!this.timer) {
      this.beat = 0;
      this.nextBeat = this.context.currentTime + .05;
      this.timer = setInterval(() => this.scheduleBeat(), 35);
      this.scheduleBeat();
    }
  }

  scheduleBeat() {
    const now = this.context.currentTime;
    if (this.nextBeat < now - interval) this.nextBeat = now + .02;
    while (this.nextBeat < now + .13) {
      const step = this.beat % 8;
      const bass = bassLine[Math.floor(this.beat / 8) % bassLine.length];
      const at = Math.max(now, this.nextBeat);
      if (step === 0 || step === 4) this.tone(128, 44, at, .17, .50, this.music);
      if (step === 2 || step === 6) this.tone(171, 77, at, .09, .12, this.music, 'triangle');
      if (step % 2) this.tone(1130, 1520, at, .042, .055, this.music, 'triangle');
      if (step === 0 || step === 3 || step === 6) this.tone(bass, bass, at + .015, .21, .24, this.music, 'triangle');
      this.beat++;
      this.nextBeat += interval;
    }
  }

  cancelVoice() {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.voiceUntil = 0;
    if (this.context) {
      const now = this.context.currentTime;
      this.music.gain.cancelScheduledValues(now);
      this.music.gain.setTargetAtTime(this.musicVolume || 0, now, .055);
    }
  }

  announce(keys, language, priority = false) {
    const context = this.context;
    if (!context || context.state !== 'running' || language === 'off') return false;
    const now = context.currentTime;
    if (this.voiceUntil > now && !priority) return false;
    this.cancelVoice();
    const pack = this.packs.get(language);
    if (!pack?.buffer) {
      const goal = keys.includes('done');
      this.tone(goal ? 523 : 740, goal ? 659 : 740, now, .13, .24, context.destination);
      if (goal) this.tone(880, 880, now + .15, .21, .22, context.destination);
      return false;
    }
    let time = now + .02;
    for (const key of keys) {
      const [offset, duration] = pack.index[key];
      const source = context.createBufferSource();
      source.buffer = pack.buffer;
      source.connect(context.destination);
      this.playing.add(source);
      source.onended = () => this.playing.delete(source);
      source.start(time, offset, duration);
      time += duration + .085;
    }
    this.voiceUntil = time;
    this.music.gain.setTargetAtTime((this.musicVolume || 0) * .28, now, .05);
    this.music.gain.setTargetAtTime(this.musicVolume || 0, time, .12);
    return true;
  }
}
