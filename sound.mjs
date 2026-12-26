export const cues = {
  eggFirst: ['第一下，稳稳开场！', 'First swing. Nicely done!'],
  eggSteady: ['节奏连上啦，稳稳的！', 'Rhythm streak. You found your groove!'],
  hinge: ['后摆时把髋部向后送。', 'Send your hips back on the backswing.'],
  low: ['前摆高度偏低，双手摆到胸前。', 'Bring your hands up to chest height.'],
  overhead: ['前摆偏高，在胸肩高度收住。', 'Keep the swing around chest to shoulder height.'],
  finish: ['前摆时把身体站直。', 'Stand tall at the top of the swing.'],
  halfway: ['过半了，稳住节奏！', 'Halfway there. Keep that rhythm!'],
  final: ['最后一次，加油！', 'One more. You’ve got this!'],
  done: ['目标达成，干得漂亮！', 'Target reached. Great work!']
};

export const guidance = {
  body: ['请侧身站到画面中央。', 'Stand sideways in the middle of the frame.'],
  shoulder: ['请露出一侧肩膀。', 'Keep one shoulder in view.'],
  hip: ['请将镜头稍微向下，露出髋部。', 'Tilt the camera down to show your hips.'],
  torso: ['请侧身，让肩和髋都入镜。', 'Stand sideways with your shoulder and hip in view.'],
  distance: ['请向镜头靠近一点。', 'Move a little closer to the camera.'],
  wrist: ['请让一只手腕的整个摆动都入镜。', 'Keep one wrist in view throughout the swing.'],
  angle: ['请转到侧面。', 'Turn sideways to the camera.'],
  limited: ['请让肩、髋和手腕完整入镜。', 'Keep your shoulder, hip and wrist in view.'],
  ready: ['已看清，可以继续。', 'I can see you now. Keep going.'],
  fast: ['节奏太快，控制下放。', 'Too fast. Control the way down.'],
  slow: ['节奏偏慢，让摆动连贯些。', 'A little slow. Keep the swing flowing.'],
  signal: ['画面暂未更新，正在恢复识别。', 'The picture paused. Reconnecting tracking.'],
  retry: ['训练已中断，请检查设备后重试。', 'Training stopped. Check the device and try again.']
};

export const rewards = {
  fifty: '好样的，真有毅力！',
  hundred: '太棒了，真了不起！'
};

export const numberParts = {
  zero: ['零', 'zero'],
  tenPrefix: ['一十', 'ten'],
  '60': ['六十', 'sixty'],
  '70': ['七十', 'seventy'],
  '80': ['八十', 'eighty'],
  '90': ['九十', 'ninety'],
  '100': ['一百', 'one hundred'],
  '200': ['二百', 'two hundred'],
  '300': ['三百', 'three hundred'],
  '400': ['四百', 'four hundred'],
  '500': ['五百', 'five hundred']
};

// Keep the visual milestone when speaking would crowd out nearby rewards.
export function allowHalfway(goal, count) {
  return goal >= 15 && Math.abs(count - 50) > 2 && Math.abs(count - 100) > 2;
}

function numberClips(key, language) {
  if (language === 'zh') return [key];
  if (!/^\d+$/.test(key) || Number(key) <= 50 || Object.hasOwn(numberParts, key)) return [key];
  const number = Number(key);
  const hundred = Math.floor(number / 100) * 100;
  const remainder = number % 100;
  const words = hundred ? [String(hundred)] : [];
  if (remainder <= 50 || remainder % 10 === 0) {
    words.push(String(remainder));
  } else {
    words.push(String(remainder - remainder % 10), String(remainder % 10));
  }
  return words;
}

// Two beats per swing at the 40-swing/minute reference pace.
const interval = 60 / 80 / 4;
const bassLine = [65.41, 55, 58.27, 49];
const closedHat = [4, 6, 8, 12, 14];
const bassSteps = [0, 6, 8, 11];

// Complete clauses from the reviewed zh 9b697317 / en 94523228 packs.
// [relative offset, seconds, gain] normalized to the count loudness.
const shortCues = {
  zh: {
    eggFirst: [0,.71,.7577], eggSteady: [1.13,.64,1.1233],
    halfway: [0,.72,.879], final: [0,.79,1.2359],
    fifty: [0,.64,.8521], hundred: [0,.71,.8511],
    fast: [0,.74,1.0641], slow: [0,.84,.7898]
  },
  en: {
    eggFirst: [0,.71,.8913], eggSteady: [0,.74,.9649],
    halfway: [0,.61,.875], final: [0,.63,.7612],
    fast: [0,.71,.9089], slow: [0,.81,.8841]
  }
};

export class TrainingAudio {
  constructor(report) {
    this.report = report;
    this.packs = new Map();
    this.playing = new Set();
  }

  unlock(language) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) { this.report('当前浏览器不支持音频。', language); return; }
    if (!this.context || this.context.state === 'closed') {
      if (this.context) {
        this.onPlaybackState?.('closed');
        clearInterval(this.timer);
        this.timer = null;
      }
      try { this.context = new Audio({latencyHint:'interactive'}); }
      catch { this.report('音频启动失败，请检查浏览器设置。', language); return; }
      this.music = this.context.createGain();
      this.music.gain.value = 0;
      this.music.connect(this.context.destination);
      const context = this.context;
      context.addEventListener('statechange', () => {
        if (this.context !== context) return;
        this.onPlaybackState?.(context.state);
        this.onOutputState?.(context.state);
      });
    }
    const context = this.context;
    const resumed = this.resume().then(() => {
      if (this.context !== context) return;
      if (context.state === 'running') this.onPlaybackState?.('running');
      else this.onOutputState?.(context.state);
    });
    const pack = ['zh', 'en'].includes(language) ? this.loadPack(language) : null;
    return Promise.all([resumed, pack]);
  }

  async resume() {
    const context = this.context;
    if (!context || context.state === 'closed' || context.state === 'running') return;
    // A browser may leave resume pending until another user gesture.
    let timeout;
    try {
      await Promise.race([context.resume(), new Promise(resolve => {
        timeout = setTimeout(resolve, 1200);
      })]);
    } catch {
      // Output state drives the retry control, including rejected resumes.
    } finally { clearTimeout(timeout); }
  }

  loadPack(language) {
    if (this.packs.has(language) && !this.packs.get(language).failed) return this.packs.get(language).ready;
    const version = language === 'zh' ? '?v=9b697317' : '?v=94523228';
    const entry = {};
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    this.packs.set(language, entry);
    entry.ready = Promise.all([
      fetch(`./audio/${language}.json${version}`, { signal: controller.signal }).then((response) => {
        if (!response.ok) throw new Error('Missing voice index');
        return response.json();
      }),
      fetch(`./audio/${language}.mp3${version}`, { signal: controller.signal }).then((response) => {
        if (!response.ok) throw new Error('Missing voice audio');
        return response.arrayBuffer();
      }).then((buffer) => this.context.decodeAudioData(buffer))
    ]).then(([index, buffer]) => {
      entry.index = index;
      entry.buffer = buffer;
      this.report('', language);
    }).catch(() => {
      entry.failed = true;
      this.report('语音未加载，暂用提示音。', language);
    }).finally(() => clearTimeout(timeout));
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
    const now = this.context.currentTime;
    const ducked = enabled && this.voiceUntil > now;
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setTargetAtTime(this.musicVolume * (ducked ? .28 : 1), now, .055);
    if (ducked) this.music.gain.setTargetAtTime(this.musicVolume, this.voiceUntil, .12);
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
      const step = this.beat % 16;
      const measure = Math.floor(this.beat / 16);
      const bass = bassLine[measure % bassLine.length];
      const at = Math.max(now, this.nextBeat);
      if (step === 0 || step === 8 || (measure % 2 === 1 && step === 14)) {
        this.tone(112, 43, at, .20, step === 0 ? .46 : .33, this.music);
      }
      if (step === 4 || step === 12) {
        this.tone(185, 112, at, .105, .18, this.music, 'triangle');
        this.tone(740, 510, at + .008, .055, .037, this.music, 'square');
      }
      if (closedHat.includes(step)) this.tone(1180, 950, at, .043, .023, this.music, 'triangle');
      if (bassSteps.includes(step)) {
        this.tone(step === 11 ? bass * 1.5 : bass, step === 11 ? bass * 1.5 : bass, at + .025, .225, .15, this.music);
      }
      if (step === 2 || step === 10) {
        this.tone(bass * 4, bass * 4, at + .02, .14, .032, this.music, 'triangle');
        this.tone(bass * 6, bass * 6, at + .02, .12, .020, this.music);
      }
      this.beat++;
      this.nextBeat += interval;
    }
  }

  finishVoice() {
    this.finished = null;
    this.resolveFinished?.();
    this.resolveFinished = null;
  }

  cancelVoice() {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.finishVoice();
    this.voiceUntil = 0;
    this.voiceKind = null;
    if (this.context) {
      const now = this.context.currentTime;
      this.music.gain.cancelScheduledValues(now);
      this.music.gain.setTargetAtTime(this.musicVolume || 0, now, .055);
    }
  }

  preview(language) {
    if (this.voiceKind === 'preview') this.cancelVoice();
    if (language !== 'zh') return this.announce(['ready'], language, 'preview');
    // The reviewed pauses are already in the audio between 8 and 13.
    const pack = this.packs.get('zh');
    const first = pack?.index?.['8'];
    const last = pack?.index?.['13'];
    if (!first || !last) return this.announce(['ready'], language, 'goal');
    return this.playClips([{buffer: pack.buffer, timing: [first[0], last[0] + last[1] - first[0]], gap: 0}], 'preview');
  }

  announce(keys, language, kind = 'cue') {
    const context = this.context;
    if (!context || context.state !== 'running' || language === 'off') return false;
    const now = context.currentTime;
    if (this.finished || (kind === 'cue' && this.voiceUntil > now)) return false;

    const clips = keys.flatMap((key) => {
      const words = numberClips(key, language);
      return words.map((word, index) => {
        const pack = this.packs.get(language);
        return { numeric: /^\d+$/.test(key), buffer: pack?.buffer, timing: pack?.index?.[word], gap: index === words.length - 1 ? .075 : .012 };
      });
    });
    if (clips.some(({ buffer, timing }) => !buffer || !timing)) {
      if (language !== 'beep' && !this.packs.get(language)?.failed && kind === 'cue') return false;
      const ping = (hz, delay = 0, duration = .13) =>
        this.tone(hz, hz, now + delay, duration, .24, context.destination);
      // Reserve the single high tick exclusively for a counted rep.
      if (keys.includes('done') || (kind === 'goal' && /^\d+$/.test(keys[0]))) {
        ping(523); ping(659, .15); ping(880, .30, .21);
      } else if (keys.includes('retry') || keys.includes('signal')) {
        ping(330); ping(262, .19); ping(196, .38, .24);
      } else if (kind === 'preview' || keys.includes('ready')) {
        ping(440); ping(660, .16);
      } else if (/^\d+$/.test(keys[0])) {
        ping(740);
      } else {
        ping(392); ping(294, .16);
      }
      return true;
    }

    // Keep the goal intact. Mid-set, fit encouragement between reps. At
    // 45 spm allow at most ~300 ms of spill into the following count.
    const key = keys[1];
    const short = shortCues[language]?.[key];
    if (short && clips[0].numeric && kind !== 'goal') {
      const cue = clips.pop();
      const [offset, duration, gain] = short;
      const lead = clips.reduce((total, clip) => total + clip.timing[1] + clip.gap, .02);
      if (lead + duration <= 1.56 || key === 'fast' || key === 'slow') {
        clips.push({ ...cue, timing: [cue.timing[0] + offset, duration], gain });
      }
    }
    return this.playClips(clips, kind);
  }

  playClips(clips, kind) {
    const context = this.context;
    if (context?.state !== 'running' || this.finished) return false;
    // A reset or output interruption cancels a scheduled source. Wait for
    // every ended event, including queued coaching phrases and English parts.
    this.finished = new Promise(resolve => { this.resolveFinished = resolve; });
    const now = context.currentTime;
    let time = Math.max(now + .02, this.voiceUntil || 0);
    this.numberEnd = Infinity;
    for (const { buffer, timing: [offset, duration], gap, numeric, gain } of clips) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      if (gain) {
        const level = context.createGain();
        level.gain.value = gain;
        source.connect(level);
        level.connect(context.destination);
      } else source.connect(context.destination);
      this.playing.add(source);
      source.onended = () => {
        if (this.playing.delete(source) && !this.playing.size) this.finishVoice();
      };
      source.start(time, offset, duration);
      if (numeric) this.numberEnd = time + duration;
      time += duration + gap;
    }
    this.voiceUntil = time;
    this.voiceKind = kind;
    this.music.gain.setTargetAtTime((this.musicVolume || 0) * .28, now, .05);
    this.music.gain.setTargetAtTime(this.musicVolume || 0, time, .12);
    return true;
  }
}
