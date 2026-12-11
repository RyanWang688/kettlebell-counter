const sides = [[11, 15, 23, 25, 27], [12, 16, 24, 26, 28]];
const visible = point => point && (point.visibility ?? 1) >= .38 &&
  Number.isFinite(point.x) && Number.isFinite(point.y) &&
  point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;

function angle(a, joint, b) {
  const ax = a.x - joint.x, ay = a.y - joint.y;
  const bx = b.x - joint.x, by = b.y - joint.y;
  const length = Math.hypot(ax, ay) * Math.hypot(bx, by);
  return length > 0 ? Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / length))) * 180 / Math.PI : NaN;
}

export function classifyLift(landmarks, width, height, move) {
  if (!landmarks || !width || !height) return null;
  const choices = sides.map(ids => ids.map(index => landmarks[index])).filter(points => points.every(visible));
  if (!choices.length) return null;
  choices.sort((a, b) => b.reduce((sum, point) => sum + (point.visibility ?? 1), 0) -
    a.reduce((sum, point) => sum + (point.visibility ?? 1), 0));
  const [shoulder, wrist, hip, knee, ankle] = choices[0].map(point => ({x: point.x * width, y: point.y * height}));
  const torso = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
  if (torso < Math.min(width, height) * .065 || hip.y <= shoulder.y) return null;

  const lean = Math.atan2(Math.abs(shoulder.x - hip.x), hip.y - shoulder.y) * 180 / Math.PI;
  const kneeAngle = angle(hip, knee, ankle);
  const hipAngle = angle(shoulder, hip, knee);
  if (lean <= 22 && kneeAngle >= 151 && hipAngle >= 150) return 'top';
  if (move === 'squat') {
    if (kneeAngle <= 114 && lean <= 43 && hip.y >= knee.y - .46 * torso &&
        wrist.y <= hip.y - .12 * torso) return 'bottom';
  } else if (lean >= 31 && hipAngle <= 142 && kneeAngle >= 106 && wrist.y >= knee.y - .26 * torso) {
    return 'bottom';
  }
  return 'middle';
}

export class LiftCycle {
  constructor() { this.reset(); }
  reset() {
    this.stage = 'stand';
    this.lastSeen = null;
    this.since = null;
  }
  sample(pose, now) {
    if (this.lastSeen !== null && now - this.lastSeen > 440) this.reset();
    if (!pose) {
      this.since = null;
      return false;
    }
    this.lastSeen = now;
    const expected = this.stage === 'lower' ? 'bottom' : 'top';
    if (pose !== expected) {
      this.since = null;
      return false;
    }
    this.since ??= now;
    if (now - this.since < 125) return false;
    const counted = this.stage === 'return';
    this.stage = this.stage === 'lower' ? 'return' : 'lower';
    this.since = null;
    return counted;
  }
}
