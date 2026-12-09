export class SwingCoach {
  constructor() {
    this.count = 0;
    this.clearCycle();
  }

  clearCycle() {
    this.lastFrame = null;
    this.offAngleSince = null;
    this.lastOffAngle = null;
    this.setupSince = null;
    this.attempt = null;
  }

  update(pose, now) {
    if (this.lastFrame !== null && now - this.lastFrame > 255) this.clearCycle();
    if (!pose) return null;
    if (!pose.sideways) {
      this.offAngleSince ??= now;
      if (now - this.offAngleSince >= 135) this.clearCycle();
      this.lastOffAngle = now;
      return null;
    }
    this.offAngleSince = null;
    this.lastFrame = now;
    if (!this.attempt) {
      this.setupSince = pose.setup ? this.setupSince ?? now : null;
      if (this.setupSince !== null && now - this.setupSince >= 20) {
        this.attempt = {
          bottomAt: now, hinge: pose.bottom, peak: Infinity,
          peakAt: now, topSince: null, extension: false
        };
      }
      return null;
    }

    const swing = this.attempt;
    if (swing.peak === Infinity && pose.setup) {
      swing.bottomAt = now;
      swing.hinge ||= pose.bottom;
      return null;
    }
    if (now - swing.bottomAt > 2300) {
      this.attempt = null;
      this.setupSince = null;
      return null;
    }
    if (pose.reach >= .45 && pose.height < .98 && pose.height < swing.peak - .025) {
      swing.peak = pose.height;
      swing.peakAt = now;
    }
    const extended = pose.upright && pose.reach > .53 && pose.height <= .61 && now - swing.bottomAt >= 125;
    swing.topSince = extended ? swing.topSince ?? now : null;
    if (swing.topSince !== null && now - swing.topSince >= 24) swing.extension = true;

    const comingDown = pose.height - swing.peak > .22 && now - swing.peakAt >= 60;
    if (!comingDown && !(pose.setup && swing.peak < Infinity)) return null;

    this.attempt = null;
    this.setupSince = pose.setup ? now : null;
    const cue = !swing.hinge ? 'hinge'
      : swing.peak < -.66 ? 'overhead'
      : swing.peak > .56 ? 'low'
      : !swing.extension ? 'finish' : null;
    if (cue) {
      if (this.lastOffAngle !== null && now - this.lastOffAngle < 1750) return { type: 'angle' };
      return { type: 'cue', cue };
    }
    return { type: 'rep', count: ++this.count };
  }
}

const SIDES = [[11, 13, 15, 23, 25, 27], [12, 14, 16, 24, 26, 28]];

export function readPose(landmarks, width, height, previousSide) {
  if (!landmarks?.length) return null;
  const sides = SIDES.map((ids) => ({
    points: ids.map((id) => ({ ...landmarks[id], x: landmarks[id].x * width, y: landmarks[id].y * height })),
    score: [ids[0], ids[2], ids[3], ids[4]].reduce((sum, id) => sum + (landmarks[id].visibility ?? 0), 0)
  }));
  const isVisible = ({ points }) => [0, 2, 3, 4].every((index) => {
    const point = points[index];
    return point.visibility >= .46 && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height;
  });
  const visible = sides.map(isVisible);
  if (!visible[0] && !visible[1]) return null;
  const best = Number(visible[1] && (!visible[0] || sides[1].score > sides[0].score));
  const side = previousSide !== null && visible[previousSide] && sides[previousSide].score >= sides[best].score - .22
    ? previousSide : best;
  const { points } = sides[side];
  const [shoulder, , wrist, hip, knee] = points;
  const torso = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
  if (torso < height * .085 || hip.y <= shoulder.y || knee.y <= hip.y) return null;

  const other = sides[1 - side].points;
  const shoulderSpread = Math.abs(shoulder.x - other[0].x) / torso;
  const hipSpread = Math.abs(hip.x - other[3].x) / torso;
  if (shoulderSpread > .76 && hipSpread > .54) return { points, side, sideways: false };

  const lean = Math.atan2(Math.abs(shoulder.x - hip.x), hip.y - shoulder.y) * 180 / Math.PI;
  const thigh = Math.atan2(knee.x - hip.x, knee.y - hip.y);
  const trunk = Math.atan2(shoulder.x - hip.x, shoulder.y - hip.y);
  const hipAngle = Math.acos(Math.max(-1, Math.min(1, Math.cos(thigh - trunk)))) * 180 / Math.PI;
  const reach = Math.abs(wrist.x - shoulder.x) / torso;
  const handHeight = (wrist.y - shoulder.y) / torso;
  const bottom = lean >= 24 && hipAngle <= 153 && wrist.y > hip.y - .19 * torso && reach < 1.42;
  const setup = bottom || (wrist.y > hip.y - .22 * torso &&
    ((lean >= 18 && hipAngle <= 160 && reach < 1.50) || (reach < .40 && handHeight > .95)));
  const upright = lean <= 23 && hipAngle >= 151;
  return { points, side, sideways: true, bottom, setup, upright, reach, height: handHeight, lean, hipAngle };
}
