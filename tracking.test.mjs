import test from 'node:test';
import assert from 'node:assert/strict';
import { SwingCoach } from './coach.mjs';
import { PoseTracker, RecordingSampler, restoreLandmarks } from './tracking.mjs';

const visibility = (x, y, confidence = .93) => ({ x, y, visibility: confidence });

test('slow playback reacts to sustained inference cost and recovers after stable samples', () => {
  const sampler = new RecordingSampler();
  let rate = sampler.observe(0, 'ready', 300, 1);
  assert.equal(rate, 1);
  rate = sampler.observe(300, 'ready', 25, rate);
  assert.equal(rate, 1);
  rate = sampler.observe(350, 'ready', 185, rate);
  rate = sampler.observe(550, 'ready', 185, rate);
  assert.equal(rate, .5);
  for (let t = 600; t <= 3000; t += 50) rate = sampler.observe(t, 'partial', 20, rate);
  assert.equal(rate, 1);
  assert.equal(sampler.incomplete(3050), false);
});

test('recording coverage rejects empty, off-angle, severely undersampled and truncated footage', () => {
  const sampler = new RecordingSampler();
  assert.equal(sampler.incomplete(1000), true);
  for (let t = 0; t < 1000; t += 50) sampler.observe(t, 'angle', 10, 1);
  assert.equal(sampler.incomplete(1000), true);
  for (let t = 1000; t < 2000; t += 50) sampler.observe(t, 'ready', 10, 1);
  assert.equal(sampler.incomplete(2000), false);
  assert.equal(sampler.incomplete(3000), true);
  sampler.observe(3000, 'ready', 10, 1);
  assert.equal(sampler.incomplete(3050), true);
});

test('one dropped section of 300 ms does not invalidate a normal recording', () => {
  const sampler = new RecordingSampler();
  for (let t = 0; t <= 9600; t += 50) {
    if (t > 4800 && t < 5100) continue;
    sampler.observe(t, 'partial', 25, 1);
  }
  assert.equal(sampler.incomplete(9600), false);
});

test('continuous video frames cannot mask a full swing lost to poor visibility', () => {
  for (const reason of ['body', 'wrist', 'angle']) {
    for (const from of [0, 1500, 3500]) {
      const sampler = new RecordingSampler();
      for (let t = 0; t < 5000; t += 50) {
        sampler.observe(t, t >= from && t < from + 1500 ? reason : 'ready', 30, 1);
      }
      assert.equal(sampler.incomplete(5000), true, reason + ' at ' + from);
    }
  }
});

test('an obscured apex exceeds the recovery limit even with otherwise complete video', () => {
  for (const loss of [200, 800]) {
    const sampler = new RecordingSampler();
    for (let t = 0; t < 9600; t += 50) {
      sampler.observe(t, t >= 7700 && t < 7700 + loss ? 'torso' : 'ready', 30, 1);
    }
    assert.equal(sampler.incomplete(9600), loss === 800);
  }
});

function sideView() {
  const points = Array.from({ length: 33 }, () => visibility(.5, .5, 0));
  for (const delta of [0, 1]) {
    const x = delta * .035;
    points[11 + delta] = visibility(.49 + x, .34);
    points[13 + delta] = visibility(.42 + x, .36);
    points[15 + delta] = visibility(.32 + x, .36);
    points[23 + delta] = visibility(.49 + x, .59);
    points[25 + delta] = visibility(.49 + x, .75);
  }
  return points;
}

test('combines an observed wrist from the other side with the stable torso', () => {
  const tracker = new PoseTracker();
  const frame = sideView();
  tracker.sample(frame, 640, 480, 0);
  frame[15].visibility = .16;
  frame[24].visibility = .26;
  const result = tracker.sample(frame, 640, 480, 33);
  assert.equal(result.reason, 'ready');
  assert.equal(result.pose.side, 0);
  assert.equal(result.pose.wristObserved, true);
  assert.equal(result.pose.points[2].x, frame[16].x * 640);
});

test('maintains the overlay briefly through occlusion and exposes the missing wrist after it', () => {
  const tracker = new PoseTracker();
  const frame = sideView();
  tracker.sample(frame, 640, 480, 0);
  frame[15].visibility = 0;
  frame[16].visibility = 0;
  assert.equal(tracker.sample(frame, 640, 480, 80).reason, 'recovering');
  assert.equal(tracker.sample(frame, 640, 480, 190).reason, 'wrist');
  assert.equal(tracker.sample(null, 640, 480, 200).reason, 'body');
});

test('accepts a visible torso and wrist when both knees are cropped', () => {
  const tracker = new PoseTracker();
  const frame = sideView();
  frame[25].visibility = frame[26].visibility = .05;
  const result = tracker.sample(frame, 480, 640, 20);
  assert.equal(result.reason, 'partial');
  assert.equal(result.pose.wristObserved, true);
  assert.equal(result.pose.upright, true);
});

test('cannot complete a swing using an unobserved wrist', () => {
  const coach = new SwingCoach();
  const base = { sideways: true, bottom: true, setup: true, reach: .4, height: 1 };
  coach.update(base, 0);
  coach.update(base, 40);
  for (const now of [150, 195, 250]) coach.update({ sideways: true, upright: true, reach: .95, height: .02, wristObserved: false }, now);
  assert.equal(coach.update({ sideways: true, reach: .94, height: .7, wristObserved: true }, 310), null);
  assert.equal(coach.count, 0);
});

test('rejects a front view whose full-body landmarks have shallow relative depth', () => {
  const tracker = new PoseTracker();
  const points = sideView();
  for (const index of [11, 12, 23, 24]) points[index].z = 0.01;
  points[11].x = .43;
  points[12].x = .57;
  points[23].x = .45;
  points[24].x = .55;
  tracker.sample(points, 640, 480, 0);
  assert.equal(tracker.sample(points, 640, 480, 50).reason, 'angle');
});

test('two low-rate frontal observations trigger guidance, but stale votes expire', () => {
  const points = sideView();
  points[12].x = .65;
  points[24].x = .59;
  for (const dt of [220, 230, 250]) {
    const tracker = new PoseTracker();
    tracker.sample(points, 640, 480, 0);
    assert.equal(tracker.sample(points, 640, 480, dt).reason, 'angle');
    assert.equal(tracker.sample(sideView(), 640, 480, dt + 500).reason, 'ready');
    assert.equal(tracker.sample(points, 640, 480, dt + 1000).reason, 'ready');
  }
});

test('a wide hinge with strong shoulder and hip depth retains side-view tracking', () => {
  const points = sideView();
  for (const id of [11, 12, 23, 24]) points[id].z = 0;
  // Front-facing projection ratios alone would reject this low-light side view.
  points[12].x = .62;
  points[24].x = .59;
  points[12].z = .42;
  points[24].z = .27;
  const tracker = new PoseTracker();
  for (const t of [0, 65, 130, 195]) {
    assert.equal(tracker.sample(points, 640, 480, t).reason, 'ready');
  }
  // A single bad depth estimate must not disable front-view rejection.
  points[24].z = 0;
  for (const t of [260, 325, 390]) tracker.sample(points, 640, 480, t);
  assert.equal(tracker.sample(points, 640, 480, 455).reason, 'angle');
});

test('uses a visible shoulder and hip even when only opposite sides are seen', () => {
  const tracker = new PoseTracker();
  const frame = sideView();
  frame[12].visibility = 0;
  frame[23].visibility = 0;
  const result = tracker.sample(frame, 640, 480, 50);
  assert.equal(result.reason, 'partial');
  assert.equal(result.pose.wristObserved, true);
  assert.equal(result.pose.points[3].x, frame[24].x * 640);
});

test('explains missing hips and shoulders separately', () => {
  const tracker = new PoseTracker();
  const frame = sideView();
  frame[23].visibility = frame[24].visibility = 0;
  assert.equal(tracker.sample(frame, 640, 480, 40).reason, 'hip');
  frame[11].visibility = frame[12].visibility = 0;
  assert.equal(tracker.sample(frame, 640, 480, 80).reason, 'shoulder');
});

test('restores padded model coordinates and excludes landmarks inferred outside the real image', () => {
  const viewport = {x: .1, y: .12, width: .8, height: .68};
  const frame = sideView().map((p) => ({ ...p, x: viewport.x + p.x * viewport.width, y: viewport.y + p.y * viewport.height }));
  frame[25].y = frame[26].y = .93;
  const result = new PoseTracker().sample(restoreLandmarks(frame, viewport), 640, 480, 20);
  assert.equal(result.reason, 'partial');
  assert.ok(Math.abs(result.pose.points[0].x - .49 * 640) < 1e-5);
  assert.equal(result.pose.points[4], null);
});


test('reacquires from one observed backswing frame after the wrist returns', () => {
  const coach = new SwingCoach();
  coach.update(null, 100);
  const bottom = { sideways:true, bottom:true, setup:true, partial:true, wristObserved:true, lean:34, reach:.32, height:1.31 };
  const top = { sideways:true, upright:true, partial:true, wristObserved:true, reach:1.12, height:.10 };
  assert.equal(coach.update(bottom, 130), null);
  assert.equal(coach.update(top, 290), null);
  assert.equal(coach.update(top, 335), null);
  assert.equal(coach.update({ ...top, height: .42 }, 410)?.type, 'rep');
  assert.equal(coach.count, 1);
});
