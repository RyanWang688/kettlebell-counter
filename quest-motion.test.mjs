import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyLift, LiftCycle } from './quest-motion.mjs';

function landmarks(positions) {
  const pose = Array(33).fill(null);
  [11,15,23,25,27].forEach((id,i) => {
    const [x, y] = positions[i];
    pose[id] = {x,y,visibility:.9};
  });
  return pose;
}

test('recognizes distinct side-on hard pull, goblet squat and standing geometry', () => {
  const stand = landmarks([[.45,.25],[.50,.34],[.45,.46],[.45,.65],[.45,.85]]);
  const squat = landmarks([[.48,.43],[.52,.50],[.43,.60],[.59,.61],[.57,.86]]);
  const deadlift = landmarks([[.56,.38],[.53,.61],[.38,.47],[.48,.64],[.45,.83]]);
  const classify = (pose, move) => classifyLift(pose,640,640,move);
  assert.equal(classify(stand, 'lift'), 'top');
  assert.equal(classify(squat, 'squat'), 'bottom');
  assert.equal(classify(squat, 'lift'), 'middle');
  assert.equal(classify(deadlift, 'lift'), 'bottom');
  assert.equal(classify(deadlift, 'squat'), 'middle');
  assert.equal(classifyLift([], 640, 640, 'squat'), null);
});

test('requires stand, stable bottom, stable return and a new bottom for the next rep', () => {
  const cycle = new LiftCycle();
  const frames = [[0,'bottom'], [150,'bottom'], [300,'top'], [450,'top'], [520,'bottom'], [670,'bottom'],
    [765,'top'], [905,'top'], [1050,'top'], [1200,'top'], [1300,'bottom'], [1460,'bottom'], [2020,'top'], [2180,'top']];
  const counted = frames.filter(([at, pose]) => cycle.sample(pose, at)).map(([at]) => at);
  assert.deepEqual(counted, [905]);
});
