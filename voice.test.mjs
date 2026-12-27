import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TrainingAudio,allowHalfway,cues,guidance,rewards} from './sound.mjs';

import { CountVoice } from './count-voice.mjs';
import { splitVoice } from './split_voice.mjs';

test('Mandarin plays one intact buffer range per utterance', () => {
  const index = JSON.parse(readFileSync(new URL('./audio/zh.json', import.meta.url)));
  const starts = [];
  const audio = new TrainingAudio(() => {});
  audio.context = {
    state:'running', currentTime:0,
    createBufferSource: () => ({
      connect(){}, stop(){},
      start(time, offset, duration){ starts.push([offset,duration]); }
    })
  };
  audio.music = {gain:{cancelScheduledValues(){}, setTargetAtTime(){}}};
  audio.packs.set('zh',{index,buffer:{}});
  const keys = [...Array.from({length:500},(_,i)=>String(i+1)), ...Object.keys(cues), ...Object.keys(guidance), ...Object.keys(rewards)];
  assert.deepEqual(Object.keys(index),keys);
  assert.equal(audio.preview('zh'),true);
  assert.deepEqual(starts.splice(0),[[index[8][0],index[13][0]+index[13][1]-index[8][0]]]);
  audio.cancelVoice();
  let end=0;
  for (const key of keys) {
    const [offset,duration]=index[key];
    assert.ok(offset>=end && duration>.2,key);
    end=offset+duration;
    assert.equal(audio.announce([key],'zh','goal'),true);
    assert.deepEqual(starts.splice(0),[index[key]],key);
    // At the fastest standard pace the number must finish before the next swing.
    if (/^\d+$/.test(key)) assert.ok(audio.voiceUntil < 60 / 45, key);
    audio.cancelVoice();
  }
  audio.announce(['500','done'],'zh','goal');
  assert.deepEqual(starts,[index[500],index.done]);
});

test('continuous preview starts on a regular beat and leaves space for every release', () => {
  const index = JSON.parse(readFileSync(new URL('./audio/zh.json', import.meta.url)));
  for (let n=1; n<500; n++) {
    const [start, duration]=index[n];
    const beat=index[n+1][0]-start;
    if (n<=7) assert.ok(Math.abs(beat-.68)<.00001);
    assert.ok(beat-duration>=.0749 && beat-duration<=.3101, String(n));
  }
});


function createVoiceHarness(language = 'zh') {
  const index = JSON.parse(readFileSync(new URL(`./audio/${language}.json`, import.meta.url)));
  const sources = [];
  const audio = new TrainingAudio(() => {});
  audio.context = {
    state: 'running', currentTime: 0,
    createGain: () => ({gain:{setValueAtTime() {}, linearRampToValueAtTime() {}}, connect(){}}),
    createBufferSource() {
      const source = {
        connect() {},
        start(time, offset, duration) {
          this.key = Object.keys(index).find(k => index[k][0] === offset);
          this.startAt = time;
          this.end = time + duration;
          sources.push(this);
        },
        stop() { this.stopped = true; }
      };
      return source;
    }
  };
  audio.music = {gain: {cancelScheduledValues() {}, setTargetAtTime() {}}};
  audio.packs.set(language, {index, buffer: {}});
  const counts = new CountVoice(audio);
  async function finish(i) {
    audio.context.currentTime = Math.max(audio.context.currentTime, sources[i].end);
    sources[i].onended();
    await Promise.resolve();
  }
  return {audio, counts, sources, finish, keys: () => sources.map(s => s.key)};
}

test('late ended events protect the full number and phrase, then use the latest count', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  counts.announce(['101', 'fast'], 'zh');
  audio.context.currentTime = audio.voiceUntil + .3;
  counts.announce(['102'], 'zh');
  assert.equal(audio.announce(['ready'], 'zh'), false);
  await finish(0);
  assert.deepEqual(keys(), ['101', 'fast']);
  counts.announce(['103'], 'zh');
  await finish(1);
  assert.deepEqual(keys(), ['101', 'fast', '103']);
  assert.ok(sources.every(s => !s.stopped));
});

test('advice is finished before a count, and a goal still completes', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  audio.announce(['torso'], 'zh');
  audio.context.currentTime = .4;
  counts.announce(['498'], 'zh');
  assert.deepEqual(keys(), ['torso']);
  counts.announce(['499', 'final'], 'zh');
  counts.announce(['500', 'done'], 'zh', 'goal');
  counts.announce(['499'], 'zh');
  assert.deepEqual(keys(), ['torso']);
  await finish(0);
  assert.deepEqual(keys(), ['torso', '500', 'done']);
  assert.equal(audio.announce(['ready'], 'zh'), false);
  await finish(1);
  await finish(2);
  assert.ok(sources.every(s => !s.stopped));
  assert.equal(audio.finished, null);
});

test('voice parts cover every clip with the original frames', () => {
  const read = name => readFileSync(new URL('./audio/' + name, import.meta.url));
  const index = JSON.parse(read('zh.json'));
  const parts = splitVoice(index, read('zh.mp3'));
  assert.deepEqual(parts.map(part => part.id), ['1','2','3','4','5','6','7','8','9','10','cues']);
  assert.deepEqual(parts.flatMap(part => part.keys), Object.keys(index));
  assert.ok(parts[0].bytes.length + parts.at(-1).bytes.length < 1.5e6, 'the opening download stays small');
  for (const { keys, start, bytes } of parts) {
    const seconds = bytes.length / 288 * 576 / 24000;
    for (const key of keys) {
      assert.ok(index[key][0] >= start && index[key][0] + index[key][1] < start + seconds, key);
    }
  }
});

test('parts load on demand, release spoken numbers and survive a failed download', async () => {
  const audio = new TrainingAudio(() => {});
  audio.context = { decodeAudioData: async () => ({}) };
  let offline = false;
  audio.fetchPart = async part => {
    if (offline) throw new Error('offline');
    part.bytes = new ArrayBuffer(8);
  };
  const parts = new Map(['1','2','3','cues'].map(id => [id, { start: 0 }]));
  audio.packs.set('zh', { index: {}, size: 50, parts });
  assert.equal(await audio.loadingFor(['50','fifty'], 'zh'), undefined);
  assert.ok(parts.get('1').buffer && parts.get('cues').buffer);
  assert.equal(audio.loadingFor(['50'], 'zh'), null);
  audio.advance('zh', 39);
  await new Promise(resolve => setTimeout(resolve));
  assert.ok(parts.get('2').buffer, 'the next part is ready before it is needed');
  audio.advance('zh', 51);
  assert.equal(parts.get('1').buffer, null);
  assert.ok(parts.get('cues').buffer);
  offline = true;
  assert.equal(await audio.loadingFor(['101'], 'zh'), false);
  offline = false;
  assert.equal(await audio.loadingFor(['101'], 'zh'), undefined);
  assert.ok(parts.get('3').buffer, 'a later count retries');
});

test('reset discards waiting work and stale events cannot release a new count', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  counts.announce(['15'], 'zh');
  counts.announce(['16'], 'zh');
  counts.clear();
  audio.cancelVoice();
  counts.announce(['1'], 'zh');
  await finish(0);
  counts.announce(['2'], 'zh');
  assert.deepEqual(keys(), ['15', '1']);
  assert.equal(sources[0].stopped, true);
  await finish(1);
  assert.deepEqual(keys(), ['15', '1', '2']);
});

test('a fast start retains the latest count while the speech pack decodes', async () => {
  const {audio, counts, keys} = createVoiceHarness();
  const pack = audio.packs.get('zh');
  pack.buffer = null;
  let ready;
  pack.ready = new Promise(resolve => { ready = resolve; });
  counts.announce(['1'], 'zh');
  counts.announce(['2'], 'zh');
  assert.deepEqual(keys(), []);
  pack.buffer = {};
  ready();
  await Promise.resolve();
  assert.deepEqual(keys(), ['2']);
});

test('50 and 100 praise survives fast reps without naming an old number', async () => {
  for (const [count, reward] of [[50,'fifty'],[100,'hundred']]) {
    const {audio, counts, sources, finish, keys} = createVoiceHarness();
    counts.announce([String(count-1)], 'zh');
    counts.announce([String(count),reward], 'zh', 'milestone');
    counts.announce([String(count+1)], 'zh');
    counts.announce([String(count+2)], 'zh');
    await finish(0);
    assert.deepEqual(keys(),[String(count-1),reward]);
    audio.context.currentTime = sources[1].end - .2;
    counts.announce([String(count+3)], 'zh');
    await finish(1);
    assert.equal(keys().at(-1),String(count+3));
    assert.ok(sources.every(s=>!s.stopped));
  }
});

test('both languages deliver 1–500 without dropping reps at 35, 40 and 45 spm', async () => {
  for (const language of ['zh', 'en']) {
    for (const spm of [35, 40, 45]) {
      const {audio, counts, sources, finish} = createVoiceHarness(language);
      const spoken = [];
      let finished = 0;
      for (let n = 1; n <= 500; n++) {
        const time = (n - 1) * 60 / spm;
        while (finished < sources.length && sources[finished].end <= time) {
          await finish(finished++);
        }
        audio.context.currentTime = time;
        const first = sources.length;
        const id = language + '/' + spm + '/' + n;
        counts.announce([String(n)], language, n === 500 ? 'goal' : 'count',
          () => spoken.push(n));
        assert.equal(spoken.length, n, id);
        // The full number, including English joins and the release gap,
        // leaves at least 50 ms at the fastest supported pace.
        assert.ok(audio.voiceUntil - time < 60 / 45 - .05, id);
        const parts = sources.slice(first).map(source => Number(source.key));
        assert.ok(parts.length > 0 && parts.every(Number.isFinite), id);
        assert.equal(parts.reduce((sum, part) => sum + part, 0), n, id);
        assert.deepEqual(parts, [...parts].sort((a, b) => b - a), id);
      }
      while (finished < sources.length) await finish(finished++);
      assert.equal(audio.finished, null);
    }
  }
});

// Whole sets as the app runs them: a forecast before each top, confirmation
// after it. Every phrase is heard in full and every number is the current rep.
test('phrases are never cut, and counting resumes with the real rep', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const realNow = performance.now;
  t.after(() => { performance.now = realNow; });
  for (const language of ['zh', 'en']) {
    for (const spm of [30, 35, 40, 45]) {
      for (const goal of [5, 14, 15, 20, 50, 60, 100, 110, 200, 400]) {
        const id = [language, spm, goal].join('/');
        const {audio, counts, sources} = createVoiceHarness(language);
        const index = audio.packs.get(language).index;
        const reps = 60 / spm;
        const top = n => n * reps;
        let now = 0, finished = 0;
        performance.now = () => now * 1000;
        const advance = async time => {
          while (now < time) {
            const next = sources[finished];
            const step = Math.min(time, next ? Math.max(now, next.end) : time, now + .05);
            const passed = step - now;
            now = audio.context.currentTime = step;
            t.mock.timers.tick(Math.round(passed * 1000));
            if (next && next.end <= now) { finished++; next.onended(); await Promise.resolve(); await Promise.resolve(); }
          }
        };
        const phrases = [];
        const starts = [];
        for (let n = 1; n <= goal; n++) {
          await advance(top(n) - .27);
          let before = sources.length;
          counts.anticipate(String(n), language, top(n) * 1000);
          await advance(top(n) + .22);
          const reward = n === 50 ? 'fifty' : n === 100 ? 'hundred' : null;
          const phrase = n === goal ? (language === 'zh' && reward) || 'done'
            : reward ? (language === 'zh' ? reward : 'eggSteady')
            : n === goal - 1 ? 'final' : n === 1 ? 'eggFirst'
            : n === Math.ceil(goal / 2) && allowHalfway(goal, n) ? 'halfway' : n === 6 ? 'eggSteady' : null;
          counts.announce(phrase ? [String(n), phrase] : [String(n)], language,
            n === goal ? 'goal' : reward || phrase === 'halfway' ? 'milestone' : 'count');
          // Advice on form is given now and then, as the camera sees a fault.
          if (n % 17 === 9 && !audio.finished && !counts.pending && !counts.reward) audio.announce(['low'], language);
          if (['done', 'fifty', 'hundred', 'halfway'].includes(phrase)) phrases.push(phrase);
        }
        await advance(top(goal) + 8);
        assert.ok(sources.every(source => !source.stopped), id + ' nothing is cut');
        for (const source of sources) assert.ok(Math.abs(source.end - source.startAt - index[source.key][1]) < 1e-9, id + ' whole clip');
        // English numbers are said in parts; joined clips are .012 s apart.
        const numbers = [];
        for (const source of sources) {
          if (!/^\d+$/.test(source.key)) { numbers.push(null); continue; }
          const last = numbers.at(-1);
          if (last && source.startAt - last.end < .02) { last.value += Number(source.key); last.end = source.end; }
          else numbers.push({ value: Number(source.key), at: source.startAt, end: source.end });
        }
        const said = numbers.filter(Boolean);
        for (const { value, at } of said) {
          assert.ok(at - top(value) < (value === goal ? 3 : .4) && at - top(value) > -.3, id + ' ' + value + ' is the rep being done: ' + (at - top(value)));
        }
        assert.deepEqual(said.map(x => x.value), [...new Set(said.map(x => x.value))].sort((x, y) => x - y), id);
        assert.equal(said.at(-1).value, goal, id);
        // Only reps made during a phrase go unspoken.
        const missed = goal - said.length;
        const spokenPhrases = sources.filter(source => !/^\d+$/.test(source.key)).length;
        assert.ok(missed <= spokenPhrases * 2, id + ' missed ' + missed + ' for ' + spokenPhrases + ' phrases');
        const all = sources.map(source => source.key);
        for (const phrase of phrases) assert.ok(all.includes(phrase), id + ' ' + phrase);
        assert.equal(audio.finished, null, id);
      }
    }
  }
});

test('200, halfway, then the rep the user is really on', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const realNow = performance.now;
  t.after(() => { performance.now = realNow; });
  let clock = 0;
  performance.now = () => clock * 1000;
  for (const resting of [false, true]) {
    clock = 0;
    const {audio, counts, sources, finish, keys} = createVoiceHarness();
    const at = time => { const passed = time - clock; clock = audio.context.currentTime = time; t.mock.timers.tick(Math.round(passed * 1000)); };
    counts.anticipate('200', 'zh', 0);
    at(.22);
    counts.announce(['200', 'halfway'], 'zh', 'milestone');
    const [number, phrase] = sources;
    at(number.end);
    await finish(0);
    at(1.23);
    counts.anticipate('201', 'zh', 1500);
    at(1.72);
    counts.announce(['201'], 'zh');
    assert.ok(phrase.end > 2.73 && phrase.end < 3, 'the phrase runs into the forecast of 202');
    if (resting) {
      at(phrase.end);
      await finish(1);
      assert.deepEqual(keys(), ['200', 'halfway'], '201 is over, so it is not read out late');
      at(3.4);
      assert.deepEqual(keys(), ['200', 'halfway', '201'], 'after a pause the last count is confirmed');
    } else {
      at(2.73);
      counts.anticipate('202', 'zh', 3000);
      assert.deepEqual(keys(), ['200', 'halfway'], 'the phrase is finished first');
      at(phrase.end);
      await finish(1);
      assert.deepEqual(keys(), ['200', 'halfway', '202']);
      assert.ok(Math.abs(sources[2].startAt - 3) < .05, 'on its beat');
    }
  }
});

test('success, ready, correction, interruption and completion have distinct earcons', () => {
  const audio = new TrainingAudio(() => {});
  audio.context = { currentTime: 0, state: 'running' };
  function pattern(key, kind) {
    const notes = [];
    audio.tone = (hz, end, at, duration) => notes.push([hz, end, at, duration]);
    assert.equal(audio.announce([key], 'beep', kind), true);
    return JSON.stringify(notes);
  }
  const tick = pattern('1','count');
  assert.equal(new Set([tick, pattern('ready'), pattern('low'), pattern('retry','goal'),
    pattern('done','goal')]).size, 5);
  for (const key of ['angle','body','signal','wrist']) assert.notEqual(pattern(key), tick);
});

test('when a reward runs late, drop the extra reminder instead of delaying completion', async () => {
  const {audio, counts, sources, keys, finish} = createVoiceHarness('en');
  counts.announce(['100','eggSteady'], 'en', 'milestone');
  audio.context.currentTime = .5;
  counts.announce(['101','final'], 'en');
  await finish(0);
  await finish(1);
  assert.deepEqual(keys(), ['100','eggSteady','100','1']);
  assert.ok(sources.every(source => !source.stopped));
});

test('suspended and interrupted outputs keep the newest number and ignore repeated resume', async () => {
  for (const state of ['suspended', 'interrupted', 'closed']) {
    const {audio, counts, finish, keys} = createVoiceHarness();
    counts.announce(['6'], 'zh');
    audio.context.state = state;
    audio.onPlaybackState(state);
    counts.announce(['7'], 'zh');
    counts.announce(['8','eggSteady'], 'zh');
    await finish(0);
    assert.deepEqual(keys(), ['6']);
    audio.context.state = 'running';
    audio.onPlaybackState('running');
    audio.onPlaybackState('running');
    assert.deepEqual(keys(), ['6','8']);
    await finish(1);
    assert.equal(audio.finished, null);
  }
});

test('route change during a number replays it, but not after its numeric part has ended', async () => {
  for (const alreadyHeard of [false,true]) {
    const {audio, counts, keys, finish} = createVoiceHarness();
    counts.announce(['50','fifty'], 'zh','goal');
    if (alreadyHeard) await finish(0);
    audio.context.state = 'interrupted';
    audio.onPlaybackState('interrupted');
    audio.context.state = 'running';
    audio.onPlaybackState('running');
    assert.deepEqual(keys(), alreadyHeard ? ['50','fifty','fifty'] : ['50','fifty','50','fifty']);
  }
});

test('frozen audio clock cannot revive old reps, and completed sets survive long interruptions', () => {
  for (const kind of ['count', 'milestone', 'goal']) {
    const {audio, counts, keys} = createVoiceHarness();
    audio.context.state = 'suspended';
    counts.announce(['50','fifty'], 'zh', kind);
    counts.pending.requestedAt -= 8000;
    if (kind === 'goal') counts.announce(['51'], 'zh');
    audio.context.state = 'running';
    audio.onPlaybackState('running');
    assert.deepEqual(keys(), kind === 'goal' ? ['50','fifty'] : []);
  }
});

test('back or restart cancels interrupted speech and stale callbacks', async () => {
  const {audio, counts, keys, finish} = createVoiceHarness();
  counts.announce(['3'], 'zh');
  counts.announce(['4'], 'zh');
  audio.context.state = 'suspended';
  audio.onPlaybackState('suspended');
  counts.clear();
  audio.context.state = 'running';
  audio.onPlaybackState('running');
  await finish(0);
  assert.deepEqual(keys(), ['3']);
});

test('an anticipated number starts on time and its confirmation adds only the phrase', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  audio.packs.get('zh').attacks = { 50: 60 };
  audio.context.outputLatency = .04;
  counts.anticipate('50', 'zh', performance.now() + 300);
  assert.deepEqual(keys(), ['50']);
  assert.ok(Math.abs(sources[0].startAt - .2) < .02, 'beat = start + attack + output delay');
  audio.context.currentTime = .5;
  counts.announce(['50','fifty'], 'zh', 'milestone');
  await finish(0);
  assert.deepEqual(keys(), ['50','fifty']);
  await finish(1);
  counts.anticipate('51', 'zh', performance.now());
  counts.announce(['51'], 'zh');
  await finish(2);
  assert.deepEqual(keys(), ['50','fifty','51'], 'no number is repeated');
});

test('a rejected swing withdraws a number before it is heard and never cuts one that is', async () => {
  for (const heard of [false, true]) {
    const {audio, counts, sources, finish, keys} = createVoiceHarness();
    counts.anticipate('7', 'zh', performance.now() + 250);
    if (heard) audio.context.currentTime = sources[0].startAt + .1;
    counts.retract();
    assert.equal(Boolean(sources[0].stopped), !heard);
    if (heard) await finish(0);
    counts.anticipate('7', 'zh', performance.now());
    counts.announce(['7'], 'zh');
    assert.deepEqual(keys(), ['7','7'], 'the next valid swing gets the number');
  }
});

test('target completion is spoken only after the last rep is confirmed', async () => {
  const {audio, counts, finish, keys} = createVoiceHarness();
  counts.anticipate('20', 'zh', performance.now());
  await finish(0);
  assert.deepEqual(keys(), ['20']);
  counts.announce(['20','done'], 'zh', 'goal');
  assert.deepEqual(keys(), ['20','done']);
  audio.context.state = 'interrupted';
  audio.onPlaybackState('interrupted');
  audio.context.state = 'running';
  audio.onPlaybackState('running');
  assert.deepEqual(keys(), ['20','done','done']);
});

test('an output change during an anticipated number still delivers the confirmed rep once', async () => {
  const {audio, counts, keys} = createVoiceHarness();
  counts.anticipate('9', 'zh', performance.now());
  audio.context.state = 'interrupted';
  audio.onPlaybackState('interrupted');
  counts.announce(['9'], 'zh');
  audio.context.state = 'running';
  audio.onPlaybackState('running');
  assert.deepEqual(keys(), ['9','9']);
});

test('readings of the same words keep one pitch and one brightness', () => {
  const checks = JSON.parse(readFileSync(new URL('./audio/checks.json', import.meta.url)));
  const spread = (column, tail) => {
    const values = [100, 200, 300, 400].map(hundred => checks[hundred + tail].at(column));
    return Math.max(...values) - Math.min(...values);
  };
  const endings = Array.from({length: 99}, (_, i) => spread(-2, i + 1)).sort((a, b) => a - b);
  const brightness = Array.from({length: 99}, (_, i) => spread(-1, i + 1)).sort((a, b) => a - b);
  // Before matching: median 3.9 semitones and 3.3 dB.
  assert.ok(endings[49] < 1 && endings[94] < 2.5, `pitch ${endings[49]} / ${endings[94]} semitones`);
  assert.ok(brightness[49] < 1 && brightness[94] < 2, `brightness ${brightness[49]} / ${brightness[94]} dB`);
});

test('every clip has a perceived beat inside its first syllable', () => {
  const read = name => JSON.parse(readFileSync(new URL('./audio/' + name, import.meta.url)));
  const attacks = read('attacks.json');
  for (const language of ['zh', 'en']) {
    assert.deepEqual(Object.keys(attacks[language]), Object.keys(read(language + '.json')));
    assert.ok(Object.values(attacks[language]).every(ms => ms >= 0 && ms < 260));
  }
});

test('tones keep a single tick per rep and can also be withdrawn', () => {
  const audio = new TrainingAudio(() => {});
  audio.context = { currentTime: 0, state: 'running' };
  audio.music = {gain: {cancelScheduledValues() {}, setTargetAtTime() {}}};
  const notes = [];
  audio.tone = (hz, end, at) => {
    const note = { hz, at, stop() { this.stopped = true; } };
    notes.push(note);
    return note;
  };
  const counts = new CountVoice(audio);
  counts.anticipate('1', 'beep', performance.now() + 200);
  counts.announce(['1','eggFirst'], 'beep');
  assert.deepEqual(notes.map(note => note.hz), [740]);
  assert.ok(Math.abs(notes[0].at - .2) < .02);
  audio.context.currentTime = 1.5;
  counts.anticipate('2', 'beep', performance.now() + 200);
  counts.retract();
  assert.equal(notes[1].stopped, true);
  audio.context.currentTime = 3;
  counts.anticipate('2', 'beep', performance.now());
  counts.announce(['2','done'], 'beep', 'goal');
  assert.deepEqual(notes.slice(2).map(note => note.hz), [740, 523, 659, 880]);
});

test('each music file is requested by the version of its contents', () => {
  const player = readFileSync(new URL('./sound.mjs', import.meta.url), 'utf8');
  for (const track of ['power', 'drive', 'focus']) {
    const file = readFileSync(new URL(`./audio/music-${track}.mp3`, import.meta.url));
    const version = createHash('sha256').update(file).digest('hex').slice(0, 8);
    assert.ok(player.includes(`${track}: '${version}'`), track);
  }
});

test('a slow phone still hears every number, however late it is recognised', () => {
  const {counts, keys} = createVoiceHarness();
  counts.anticipate('8', 'zh', performance.now() - 450);
  counts.announce(['8'], 'zh');
  assert.deepEqual(keys(), ['8']);
});
