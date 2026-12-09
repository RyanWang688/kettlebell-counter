import assert from 'node:assert/strict';
import test from 'node:test';
import { SwingCoach } from './coach.mjs';

const backswing = { sideways: true, setup: true, bottom: true, reach: .6, height: .95 };
const rising = { sideways: true, reach: .8, height: .72 };
const peak = { sideways: true, upright: true, reach: 1.03, height: -.05 };
const falling = { sideways: true, upright: true, reach: .99, height: .28 };

function swing(coach, t, bottom = backswing, top = peak, down = falling) {
  const samples = [[bottom, 0], [bottom, 45], [rising, 150], [top, 230], [top, 270], [down, 350]];
  return samples.map(([pose, offset]) => coach.update(pose, t + offset)).filter(Boolean);
}

test('counts one completed standard cycle and never counts a held peak twice', () => {
  const coach = new SwingCoach();
  assert.deepEqual(swing(coach, 0), [{ type: 'rep', count: 1 }]);
  for (let time = 390; time < 1200; time += 40) assert.equal(coach.update(peak, time), null);
  assert.deepEqual(swing(coach, 1250), [{ type: 'rep', count: 2 }]);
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
