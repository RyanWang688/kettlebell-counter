import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TrainingAudio,cues,guidance,rewards} from './sound.mjs';

import { CountVoice } from './count-voice.mjs';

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


function createVoiceHarness() {
  const index = JSON.parse(readFileSync(new URL('./audio/zh.json', import.meta.url)));
  const sources = [];
  const audio = new TrainingAudio(() => {});
  audio.context = {
    state: 'running', currentTime: 0,
    createBufferSource() {
      const source = {
        connect() {},
        start(time, offset, duration) {
          this.key = Object.keys(index).find(k => index[k][0] === offset);
          this.end = time + duration;
          sources.push(this);
        },
        stop() { this.stopped = true; }
      };
      return source;
    }
  };
  audio.music = {gain: {cancelScheduledValues() {}, setTargetAtTime() {}}};
  audio.packs.set('zh', {index, buffer: {}});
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

test('a goal wins over pending counts without cutting off guidance or its own completion', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  audio.announce(['angle'], 'zh');
  counts.announce(['498'], 'zh');
  counts.announce(['499', 'final'], 'zh');
  counts.announce(['500', 'done'], 'zh', 'goal');
  counts.announce(['499'], 'zh');
  assert.deepEqual(keys(), ['angle']);
  await finish(0);
  assert.deepEqual(keys(), ['angle', '500', 'done']);
  await finish(1);
  assert.equal(audio.announce(['ready'], 'zh'), false);
  await finish(2);
  assert.ok(sources.every(s => !s.stopped));
  assert.equal(audio.finished, null);
});

test('reset discards waiting work and stale events cannot release a new count', async () => {
  const {audio, counts, sources, finish, keys} = createVoiceHarness();
  counts.announce(['15'], 'zh');
  counts.announce(['16'], 'zh');
  counts.clear();
  audio.cancelVoice();
  counts.announce(['1'], 'zh');
  counts.announce(['2'], 'zh');
  await finish(0);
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

test('50 and 100 survive fast reps and still coalesce stale numbers', async () => {
  for (const [count, reward] of [[50,'fifty'],[100,'hundred']]) {
    const {counts, sources, finish, keys} = createVoiceHarness();
    counts.announce([String(count-1)], 'zh');
    counts.announce([String(count),reward], 'zh', 'milestone');
    counts.announce([String(count+1)], 'zh');
    counts.announce([String(count+2)], 'zh');
    await finish(0);
    await finish(1);
    assert.deepEqual(keys(),[String(count-1),String(count),reward]);
    await finish(2);
    assert.equal(keys().at(-1),String(count+2));
    assert.ok(sources.every(s=>!s.stopped));
  }
});
