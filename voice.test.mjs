import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TrainingAudio,cues,guidance} from './sound.mjs';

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
  const keys = [...Array.from({length:500},(_,i)=>String(i+1)), ...Object.keys(cues), ...Object.keys(guidance)];
  assert.deepEqual(Object.keys(index),keys);
  assert.equal(audio.preview('zh'),true);
  assert.deepEqual(starts.splice(0),[[index[8][0],index[13][0]+index[13][1]-index[8][0]]]);
  let end=0;
  for (const key of keys) {
    const [offset,duration]=index[key];
    assert.ok(offset>=end && duration>.2,key);
    end=offset+duration;
    assert.equal(audio.announce([key],'zh','goal'),true);
    assert.deepEqual(starts.splice(0),[index[key]],key);
    // At the fastest standard pace the number must finish before the next swing.
    if (/^\d+$/.test(key)) assert.ok(audio.voiceUntil < 60 / 45, key);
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
