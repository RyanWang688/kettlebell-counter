import test from 'node:test';
import assert from 'node:assert/strict';
import { SwingCoach } from './coach.mjs';
import { PoseTracker, restoreLandmarks } from './tracking.mjs';

const visibility = (x, y, confidence = .93) => ({ x, y, visibility: confidence });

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
