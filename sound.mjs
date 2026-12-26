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

import { download } from './download.mjs';

// Two beats per swing at the 40-swing/minute reference pace.
// Original loops from render_music.py. Each file holds a little more than one
// repeat, so the padding that MP3 adds never falls inside the loop.
const musicTracks = { power: '8c4158fb', drive: 'f25a5238', focus: '724237ca' };
const loopSeconds = 24;
// Music level under speech.
const duck = .28;

// Complete clauses from the reviewed zh 0c8897c9 / en 94523228 packs.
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

function cutLoop(context, decoded) {
  const rate = decoded.sampleRate;
  const length = Math.round(loopSeconds * rate);
  const from = Math.round(.25 * rate);
  const blend = Math.round(.02 * rate);
  const loop = context.createBuffer(decoded.numberOfChannels, length, rate);
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const data = decoded.getChannelData(channel);
    const cut = data.slice(from, from + length);
    // Encoding differs slightly between repeats. Blend across the join.
    for (let i = 0; i < blend; i++) cut[i] += (data[from + length + i] - cut[i]) * (1 - i / blend);
    loop.getChannelData(channel).set(cut);
  }
  return loop;
}

export class TrainingAudio {
  constructor(report) {
    this.report = report;
    this.packs = new Map();
    this.playing = new Set();
    this.track = 'power';
  }

  unlock(language) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) { this.report('当前浏览器不支持音频。', language); return; }
    if (!this.context || this.context.state === 'closed') {
      if (this.context) {
        this.onPlaybackState?.('closed');
        this.loop = null;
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
    let entry = this.packs.get(language);
    if (!entry || entry.failed) {
      entry = language === 'zh' ? this.openParts(language, '0c8897c9') : this.openWhole(language, '94523228');
      this.packs.set(language, entry);
    } else if (entry.parts) {
      // A long set releases its first numbers. Bring them back for the next.
      entry.ready = this.openingParts(entry).catch(() => { this.reportMissing(language); });
    }
    return entry.ready;
  }

  reportMissing(language) {
    this.report('语音未加载，暂用提示音。', language);
  }

  // Without this table numbers still play, only their beat is less even.
  async loadAttacks(entry, language) {
    try {
      this.attacks ??= download('./audio/attacks.json?v=a728a1c9')
        .then(bytes => JSON.parse(new TextDecoder().decode(bytes)));
      entry.attacks = (await this.attacks)[language];
    } catch { this.attacks = null; }
  }

  openWhole(language, version) {
    const entry = {};
    const load = file => download(`./audio/${language}.${file}?v=${version}`);
    void this.loadAttacks(entry, language);
    entry.ready = Promise.all([load('json'), load('mp3').then(bytes => this.context.decodeAudioData(bytes))])
      .then(([index, buffer]) => {
        entry.index = JSON.parse(new TextDecoder().decode(index));
        entry.buffer = buffer;
        this.report('', language);
      }).catch(() => {
        entry.failed = true;
        this.reportMissing(language);
      });
    return entry;
  }

  // Large packs come in parts of 50 counts plus one for the phrases.
  openParts(language, version) {
    const entry = { version };
    void this.loadAttacks(entry, language);
    const load = name => download(`./audio/${language}${name}.json?v=${version}`)
      .then(bytes => JSON.parse(new TextDecoder().decode(bytes)));
    entry.ready = Promise.all([load(''), load('-parts')]).then(([index, { size, parts }]) => {
      entry.index = index;
      entry.size = size;
      entry.parts = new Map(Object.entries(parts).map(([id, start]) =>
        [id, { start, url: `./audio/${language}-${id}.mp3?v=${version}` }]));
      return this.openingParts(entry);
    }).then(() => this.report('', language)).catch(() => {
      entry.failed = true;
      this.reportMissing(language);
    });
    return entry;
  }

  openingParts(entry) {
    return Promise.all([this.loadPart(entry.parts.get('1')), this.loadPart(entry.parts.get('cues'))]);
  }

  fetchPart(part) {
    part.fetching ??= download(part.url).then(bytes => { part.bytes = bytes; })
      .finally(() => { part.fetching = null; });
    return part.fetching;
  }

  // Keep the small compressed file and decode it again whenever needed.
  loadPart(part) {
    if (part.buffer) return Promise.resolve();
    part.loading ??= (part.bytes ? Promise.resolve() : this.fetchPart(part))
      .then(() => this.context.decodeAudioData(part.bytes.slice(0)))
      .then(buffer => { part.buffer = buffer; })
      .finally(() => { part.loading = null; });
    return part.loading;
  }

  partFor(pack, word) {
    return pack.parts.get(/^\d+$/.test(word) ? String(Math.ceil(Number(word) / pack.size)) : 'cues');
  }

  clip(language, word) {
    const pack = this.packs.get(language);
    const timing = pack?.index?.[word];
    if (!timing) return {};
    if (!pack.parts) return { buffer: pack.buffer, timing };
    const part = this.partFor(pack, word);
    return { buffer: part?.buffer, timing: [timing[0] - (part?.start ?? 0), timing[1]] };
  }

  // Resolves when these words can be tried, or null if nothing is on its way.
  loadingFor(keys, language) {
    const pack = this.packs.get(language);
    if (!pack || pack.failed || pack.buffer) return null;
    if (!pack.parts) return pack.ready;
    const missing = keys.flatMap(key => numberClips(key, language)).map(word => this.partFor(pack, word))
      .filter(part => part && !part.buffer);
    if (!missing.length) return null;
    return Promise.all(missing.map(part => this.loadPart(part))).then(() => this.report('', language), () => {
      // This count uses the tone. The next one tries the download again.
      this.reportMissing(language);
      return false;
    });
  }

  // Fetch the rest of the set in order, after the camera is running.
  async prefetch(language, goal) {
    const pack = this.packs.get(language);
    await pack?.ready;
    if (!pack?.parts) return;
    for (let id = 1; id <= Math.ceil(goal / pack.size); id++) {
      const part = pack.parts.get(String(id));
      if (part && !part.bytes) await this.fetchPart(part).catch(() => {});
    }
  }

  // Decode one part ahead and release numbers that cannot be spoken again.
  advance(language, count) {
    const pack = this.packs.get(language);
    if (!pack?.parts) return;
    const current = Math.ceil(count / pack.size);
    for (const [id, part] of pack.parts) {
      if (id !== 'cues' && Number(id) < current) part.buffer = null;
    }
    const next = pack.parts.get(String(Math.ceil((count + 12) / pack.size)));
    if (next) void this.loadPart(next).catch(() => {});
  }

  tone(frequency, endFrequency, time, duration, volume, destination, waveform = 'sine') {
    const { context } = destination;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(frequency, time);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, time + duration);
    gain.gain.setValueAtTime(.001, time);
    gain.gain.exponentialRampToValueAtTime(volume, time + .012);
    gain.gain.exponentialRampToValueAtTime(.001, time + duration);
    oscillator.connect(gain).connect(destination);
    oscillator.start(time);
    oscillator.stop(time + duration);
    return oscillator;
  }

  chooseMusic(track) {
    if (!(track in musicTracks) || track === this.track) return;
    this.track = track;
    this.musicBuffer = null;
    this.stopLoop();
  }

  // The loop repeats on the audio thread, so pose inference on the main thread
  // cannot delay or drop a beat.
  async loadMusic() {
    if (!this.context || this.musicBuffer || this.loadingMusic === this.track) return;
    const { context, track } = this;
    this.loadingMusic = track;
    try {
      const data = await download(`./audio/music-${track}.mp3?v=${musicTracks[track]}`);
      const decoded = await context.decodeAudioData(data);
      if (this.track !== track) return;
      this.musicBuffer = cutLoop(context, decoded);
      if (this.musicWanted) this.startLoop();
    } catch (error) {
      console.warn('Training music unavailable:', error);
    } finally { if (this.loadingMusic === track) this.loadingMusic = null; }
  }

  startLoop() {
    if (this.loop || !this.musicBuffer) return;
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    const fade = this.context.createGain();
    source.buffer = this.musicBuffer;
    source.loop = true;
    source.connect(fade).connect(this.music);
    source.start(now + .05);
    this.loop = { source, fade };
  }

  stopLoop() {
    if (!this.loop) return;
    const now = this.context.currentTime;
    this.loop.fade.gain.setTargetAtTime(0, now, .06);
    this.loop.source.stop(now + .3);
    this.loop = null;
  }

  setMusic(enabled, volume) {
    if (!this.context) return;
    this.musicVolume = enabled ? volume : 0;
    this.musicWanted = enabled;
    const now = this.context.currentTime;
    const ducked = enabled && this.voiceUntil > now;
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setTargetAtTime(this.musicVolume * (ducked ? duck : 1), now, .055);
    if (ducked) this.music.gain.setTargetAtTime(this.musicVolume, this.voiceUntil, .12);
    if (enabled) {
      if (this.context.state === 'closed') return;
      this.startLoop();
      void this.loadMusic();
    } else this.stopLoop();
  }

  // Advice gives way to a counted rep. The status line still shows it.
  yieldCue() {
    if (!this.finished || this.voiceKind !== 'cue') return;
    const now = this.context.currentTime;
    this.cueGain.gain.setValueAtTime(1, now);
    this.cueGain.gain.linearRampToValueAtTime(0, now + .03);
    for (const source of this.playing) source.stop(now + .03);
    this.playing.clear();
    this.music.gain.cancelScheduledValues(now);
    this.voiceUntil = now + .03;
    this.voiceKind = null;
    this.finishVoice();
  }

  finishVoice() {
    this.finished = null;
    this.resolveFinished?.();
    this.resolveFinished = null;
  }

  cancelVoice() {
    for (const source of [...this.playing, ...this.pings ?? []]) source?.stop();
    this.pings = null;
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
    const { buffer, timing: first } = this.clip('zh', '8');
    const { timing: last } = this.clip('zh', '13');
    if (!buffer || !first || !last) return this.announce(['ready'], language, 'goal');
    return this.playClips([{buffer, timing: [first[0], last[0] + last[1] - first[0]], gap: 0}], 'preview');
  }

  // Context time at which a clip must start for its beat to be heard at
  // wallTime (performance.now). Outputs report their own delay.
  startFor(key, language, wallTime) {
    const context = this.context;
    if (!context) return undefined;
    const delay = context.outputLatency || context.baseLatency || 0;
    const [word] = numberClips(key, language);
    const attack = (this.packs.get(language)?.attacks?.[word] ?? 0) / 1000;
    return context.currentTime + (wallTime - performance.now()) / 1000 - delay - attack;
  }

  // Start time of a voice that has been scheduled but cannot be heard yet.
  get voiceIsAhead() {
    return Boolean(this.finished || this.pings?.length) && this.context.currentTime < this.voiceStart - .005;
  }

  // options.at: context time for the first clip. options.lead: seconds of
  // speech this phrase continues, when its number was started earlier.
  // options.append: join the number that is still playing without a break.
  announce(keys, language, kind = 'cue', { at, lead: spoken = 0, append = false } = {}) {
    const context = this.context;
    if (!context || context.state !== 'running' || language === 'off') return false;
    const now = context.currentTime;
    if ((this.finished && !append) || (kind === 'cue' && this.voiceUntil > now)) return false;

    const clips = keys.flatMap((key) => {
      const words = numberClips(key, language);
      return words.map((word, index) => {
        return { numeric: /^\d+$/.test(key), ...this.clip(language, word), gap: index === words.length - 1 ? .075 : .012 };
      });
    });
    if (clips.some(({ buffer, timing }) => !buffer || !timing)) {
      if (language !== 'beep' && !this.packs.get(language)?.failed && kind === 'cue') return false;
      // With tones only, a counted rep is its tick. Extra phrases stay silent.
      if (spoken && kind !== 'goal') return false;
      this.pings = [];
      this.voiceStart = Math.max(now, at || 0);
      const ping = (hz, delay = 0, duration = .13) =>
        this.pings.push(this.tone(hz, hz, Math.max(now, at || 0) + delay, duration, .24, context.destination));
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
    const key = spoken ? keys[0] : keys[1];
    const short = shortCues[language]?.[key];
    if (short && (spoken || clips[0].numeric) && kind !== 'goal') {
      const cue = clips.pop();
      const [offset, duration, gain] = short;
      const lead = clips.reduce((total, clip) => total + clip.timing[1] + clip.gap, spoken || .02);
      if (lead + duration <= 1.56 || key === 'fast' || key === 'slow') {
        clips.push({ ...cue, timing: [cue.timing[0] + offset, duration], gain });
      }
    }
    // The number already used the time that this extra phrase needs.
    if (!clips.length) return false;
    const played = this.playClips(clips, kind, at, append);
    if (clips[0].numeric && kind !== 'preview') this.advance(language, Number(keys[0]));
    return played;
  }

  playClips(clips, kind, at = 0, append = false) {
    const context = this.context;
    if (context?.state !== 'running' || (this.finished && !append)) return false;
    // A reset or output interruption cancels a scheduled source. Wait for
    // every ended event, including queued coaching phrases and English parts.
    if (!append) this.finished = new Promise(resolve => { this.resolveFinished = resolve; });
    const now = context.currentTime;
    // Clips end in silence, so a phrase may start a little inside it.
    let time = Math.max(now + .005, (this.voiceUntil || 0) - (append ? .06 : 0), at);
    if (append) this.music.gain.cancelScheduledValues(now);
    else {
      this.voiceStart = time;
      this.numberEnd = Infinity;
    }
    let output = context.destination;
    if (kind === 'cue') {
      output = this.cueGain = context.createGain();
      output.connect(context.destination);
    }
    for (const { buffer, timing: [offset, duration], gap, numeric, gain } of clips) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      if (gain) {
        const level = context.createGain();
        level.gain.value = gain;
        source.connect(level);
        level.connect(output);
      } else source.connect(output);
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
    this.music.gain.setTargetAtTime((this.musicVolume || 0) * duck, Math.max(now, this.voiceStart - .1), .05);
    this.music.gain.setTargetAtTime(this.musicVolume || 0, time, .12);
    return true;
  }
}
