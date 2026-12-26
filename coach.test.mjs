import assert from 'node:assert/strict';
import test from 'node:test';
import { SwingCoach, referencePace } from './coach.mjs';

const backswing = { sideways: true, setup: true, bottom: true, reach: .6, height: .95 };
const rising = { sideways: true, reach: .8, height: .72 };
const peak = { sideways: true, upright: true, reach: 1.03, height: -.05 };
const falling = { sideways: true, upright: true, reach: .99, height: .28 };

function swing(coach, t, bottom = backswing, top = peak, down = falling) {
  const samples = [[bottom, 0], [bottom, 45], [rising, 150], [top, 230], [top, 270], [down, 350], [down, 440]];
  return samples.map(([pose, offset]) => coach.update(pose, t + offset)).filter(Boolean);
}

test('counts one completed standard cycle and never counts a held peak twice', () => {
  const coach = new SwingCoach();
  assert.deepEqual(swing(coach, 0), [{ type: 'rep', count: 1 }]);
  for (let time = 390; time < 1200; time += 40) assert.equal(coach.update(peak, time), null);
  assert.deepEqual(swing(coach, 1250), [{ type: 'rep', count: 2 }]);
});

test('resting with the arms down expires a previous hinge while preserving the next swing', () => {
  const coach = new SwingCoach();
  const idle = { ...backswing, bottom: false, upright: true, height: 1.2, reach: .05 };
  for (let t = 0; t < 250; t += 50) coach.update(backswing, t);
  for (let t = 250; t < 30250; t += 50) coach.update(idle, t);
  assert.deepEqual(swing(coach, 30250, idle), [{type: 'cue', cue: 'hinge'}]);
  assert.equal(coach.count, 0);
  assert.deepEqual(swing(coach, 30750), [{type:'rep', count:1}]);
});

test('a short upright transition between a real hinge and a rise remains countable', () => {
  const coach = new SwingCoach();
  coach.update(backswing, 0);
  coach.update(backswing, 40);
  assert.deepEqual(swing(coach, 90, {...backswing, bottom: false}), [{type:'rep', count:1}]);
});

for (const [cue, bottom, top, down] of [
  ['hinge', { ...backswing, bottom: false }, peak, falling],
  ['low', backswing, { ...peak, height: .58 }, { ...falling, height: .85 }],
  ['overhead', backswing, { ...peak, height: -.77 }, falling],
  ['finish', backswing, { ...peak, upright: false }, { ...falling, upright: false }]
]) {
  test(`gives the ${cue} cue without incrementing`, () => {
    const coach = new SwingCoach();
    assert.deepEqual(swing(coach, 0, bottom, top, down), [{ type: 'cue', cue }]);
    assert.equal(coach.count, 0);
  });
}

test('discards an interrupted or front-facing cycle', () => {
  const coach = new SwingCoach();
  coach.update(backswing, 0);
  coach.update(backswing, 45);
  coach.update(null, 70);
  coach.update(peak, 320);
  assert.equal(coach.update(falling, 450), null);
  coach.update(backswing, 700);
  coach.update(backswing, 760);
  coach.update({ sideways: false }, 820);
  coach.update({ sideways: false }, 970);
  coach.update(peak, 1010);
  assert.equal(coach.update(falling, 1110), null);
  assert.equal(coach.count, 0);
});

test('asks for a side view before judging a cue from a mixed angle', () => {
  const coach = new SwingCoach();
  coach.update({ sideways: false }, 0);
  assert.deepEqual(swing(coach, 30, { ...backswing, bottom: false }), [{ type: 'angle' }]);
  assert.equal(coach.count, 0);
});

function continuousSwings(period, repetitions) {
  const coach = new SwingCoach();
  const results = [];
  const poses = [backswing, backswing, rising, peak, peak, falling];
  const fractions = [0, .05, .25, .4, .48, .68];
  for (let rep = 0; rep < repetitions; rep++) {
    for (let offset = 0; offset < period; offset += 25) {
      const i = fractions.findLastIndex((fraction) => offset >= period * fraction);
      const result = coach.update(poses[i], rep * period + offset);
      if (result) results.push(result);
    }
  }
  return results;
}

test('coaches sustained fast and slow swings without dropping valid form counts', () => {
  for (const [interval, pace] of [[1250, 'fast'], [2000, 'slow']]) {
    const results = continuousSwings(interval, 4);
    assert.deepEqual(results.map((result) => result.count), [1, 2, 3, 4]);
    assert.deepEqual(results.map((result) => result.pace), [undefined, undefined, undefined, pace]);
  }
  const regular = continuousSwings(1500, 4);
  assert.equal(regular.at(-1).spm, referencePace.target);
  assert.ok(regular.every((result) => !result.pace));
});

test('a break or lost tracking never produces a slow pace warning', () => {
  const coach = new SwingCoach();
  for (const start of [0, 3000, 6200, 10000]) {
    assert.deepEqual(swing(coach, start), [{ type: 'rep', count: coach.count }]);
  }
});

function reachVerifiedTop(coach) {
  for (const [pose, time] of [[backswing, 0], [backswing, 45], [rising, 150], [peak, 230], [peak, 270]]) {
    assert.equal(coach.update(pose, time), null);
  }
}

test('recovers a dropped-frame return only after an observed backswing and top', () => {
  const coach = new SwingCoach();
  reachVerifiedTop(coach);
  assert.equal(coach.update(null, 550), null);
  assert.deepEqual(coach.update(falling, 590), {type: 'rep', count: 1});
  assert.equal(coach.update(falling, 620), null);
});

test('does not invent reps after long gaps, a front view, or an unseen return', () => {
  const cases = [
    [[falling, 710]],
    [[{sideways:false}, 400], [falling, 595]],
    [[{...falling, wristObserved:false}, 590], [falling, 630]],
    [[peak, 590], [falling, 630]]
  ];
  for (const samples of cases) {
    const coach = new SwingCoach();
    reachVerifiedTop(coach);
    for (const [pose, time] of samples) assert.equal(coach.update(pose, time), null);
    assert.equal(coach.count, 0);
  }
});

test('ignores a false return on the way up and counts the real return', () => {
  const coach = new SwingCoach();
  const samples = [[backswing, 0], [backswing, 45], [{...rising, height:.37}, 150],
    [{...rising, height:.72}, 221], [peak, 271], [peak, 320], [falling, 420]];
  assert.deepEqual(samples.map(([pose, time]) => coach.update(pose, time)).filter(Boolean),
    [{type:'rep', count:1}]);
});

test('a real downswing confirms a sparse high point, but a wrist glitch cannot', () => {
  const bottom = { ...backswing, lean: 36, wristObserved: true };
  const high = { ...peak, wristObserved: true };
  const returned = { ...falling, height: .73, wristObserved: true };
  for (const [end, valid] of [[returned, true], [{...returned, wristObserved:false}, false],
    [{...returned, upright:false}, false], [{...returned, reach:.3}, false]]) {
    const coach = new SwingCoach();
    coach.update(bottom, 0);
    coach.update({...rising, wristObserved:true}, 100);
    coach.update(high, 200);
    coach.update(end, 300);
    assert.equal(coach.count, Number(valid));
  }
});

test('low frame rate tolerates one missing sample but never bridges a long disappearance', () => {
  for (const missing of [1, 2]) {
    const coach = new SwingCoach();
    const bottom = {...backswing, lean:36, wristObserved:true};
    const high = {...peak, wristObserved:true};
    for (let n=0; n<4; n++) coach.update(bottom, n*160);
    for (let n=0; n<missing; n++) coach.update(null, 640+n*160);
    const t=640+missing*160;
    coach.update(high,t);
    coach.update(high,t+160);
    coach.update({...falling,wristObserved:true},t+320);
    assert.equal(coach.count, missing===1 ? 1 : 0);
  }
});

test('varied sample alignment and changing cadence count one rep per complete cycle', () => {
  const tempos = [20,30,40,50,60,75,60,45,30,20];
  for (const fps of [8,12,15,24,30,60]) {
    for (const phase of [0,.25,.5,.75]) {
      const coach = new SwingCoach();
      let t = phase*1000/fps, start=0;
      for (const tempo of tempos) {
        const period = 60000/tempo;
        const before = coach.count;
        while (t<start+period) {
          const part=(t-start)/period;
          const pose = part<.23 ? backswing : part<.37 ? rising :
            part<.61 ? peak : part<.8 ? falling : rising;
          coach.update({...pose, wristObserved:true, lean:pose===backswing?36:8}, t);
          t+=1000/fps;
        }
        assert.equal(coach.count,before+1,JSON.stringify({fps,phase,tempo}));
        start+=period;
      }
    }
  }
});

test('forecasts the top before it happens without counting early', () => {
  const coach = new SwingCoach();
  let forecast = null;
  let seenAt;
  for (let t = 0; t <= 1100; t += 33) {
    const height = 1.02 - 1.12 * Math.sin(Math.min(1, Math.max(0, (t - 250) / 900)) * Math.PI);
    const pose = height > .9 ? { ...backswing, wristObserved: true, lean: 40, height }
      : { sideways: true, wristObserved: true, upright: height < .7, reach: .9, height, lean: 10 };
    const result = coach.update(pose, t);
    if (coach.forecast && !forecast) {
      forecast = coach.forecast;
      seenAt = t;
      assert.equal(coach.count, 0, 'a forecast is not a count');
    }
    if (result) assert.deepEqual(result, { type: 'rep', count: 1 });
  }
  assert.equal(coach.count, 1);
  assert.equal(forecast.count, 1);
  assert.ok(seenAt < 700 - 100, 'known well before the top');
  assert.ok(Math.abs(forecast.at - 700) < 90, String(forecast.at));
  assert.equal(coach.forecast, null, 'the confirmed rep closes its forecast');
});

test('never forecasts a swing without a hinge, an upright finish or enough height', () => {
  for (const [bottom, top, down] of [
    [{ ...backswing, bottom: false }, peak, falling],
    [backswing, { ...peak, upright: false }, { ...falling, upright: false }],
    [backswing, { ...peak, height: .58 }, { ...falling, height: .85 }]
  ]) {
    const coach = new SwingCoach();
    for (const [pose, t] of [[bottom, 0], [bottom, 45], [rising, 150], [top, 230], [top, 270], [down, 350], [down, 440]]) {
      coach.update(pose, t);
      assert.equal(coach.forecast, null);
    }
    assert.equal(coach.count, 0);
  }
});

test('withdraws a forecast when the swing goes overhead or tracking is lost', () => {
  for (const fail of [
    coach => coach.update({ ...peak, height: -.77 }, 330),
    coach => coach.update({ sideways: false }, 330) ?? coach.update({ sideways: false }, 480),
  ]) {
    const coach = new SwingCoach();
    for (const [pose, t] of [[backswing, 0], [backswing, 45], [rising, 150], [{ ...peak, height: .3 }, 230], [{ ...peak, height: .2 }, 270]]) coach.update(pose, t);
    assert.ok(coach.forecast);
    fail(coach);
    assert.equal(coach.forecast, null);
    assert.equal(coach.count, 0);
  }
});
