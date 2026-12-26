const SIDES = [[11, 13, 15, 23, 25, 27], [12, 14, 16, 24, 26, 28]];

// Use recording time for coverage and wall time for processing cost. A
// background pause must not look like missing footage or a slower device.
export class RecordingSampler {
  constructor() {
    this.lastMs = 0;
    this.missingMs = 0;
    this.usable = 0;
    this.lateStart = false;
    this.longestLossMs = 0;
    this.lostSince = null;
    this.slow = 0;
    this.sparse = 0;
    this.fast = 0;
  }

  observe(timeMs, reason, inferenceMs, rate) {
    const gap = timeMs - this.lastMs;
    if (gap > 255) this.missingMs += gap;
    this.lastMs = timeMs;
    if (reason === 'ready' || reason === 'partial') {
      if (this.lostSince !== null) {
        this.longestLossMs = Math.max(this.longestLossMs, timeMs - this.lostSince);
        this.lostSince = null;
      }
      if (!this.usable) this.lateStart = timeMs >= 60000 / 45;
      this.usable++;
    } else if (this.usable) this.lostSince ??= timeMs;

    // Account for waits between decoded frames as well as inference.
    // A cold first inference or a single dropped frame is not a trend.
    // Keep separate streaks: a single slow inference also delays the NEXT
    // frame callback. Combining them would count one stall twice.
    this.slow = inferenceMs * rate > 115 ? this.slow + 1 : 0;
    this.sparse = gap > 115 ? this.sparse + 1 : 0;
    this.fast = inferenceMs * (rate + .25) < 85 && gap < 100 ? this.fast + 1 : 0;
    if ((this.slow >= 2 || this.sparse >= 2) && rate > .25) {
      const cost = this.slow >= 2 ? inferenceMs : gap / rate;
      this.slow = this.sparse = 0;
      return Math.max(.25, Math.floor(100 / cost * 4) / 4);
    }
    if (this.fast >= 24 && rate < 1) {
      this.fast = 0;
      return rate + .25;
    }
    return rate;
  }

  incomplete(endMs) {
    const tail = endMs - this.lastMs;
    const missed = this.missingMs + (tail > 255 ? tail : 0);
    // A blackout past the coach's 420 ms recovery limit can hide the
    // entire apex. Allow more time to acquire the body at startup.
    const tailLoss = this.lostSince === null ? 0 : endMs - this.lostSince;
    return this.usable < 3 || this.lateStart || Math.max(this.longestLossMs, tailLoss) > 420 ||
      missed > Math.max(420, endMs * .1);
  }
}

function usable(point, confidence) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    (point.visibility ?? 1) >= confidence && point.x >= -.015 && point.x <= 1.015 && point.y >= -.015 && point.y <= 1.015;
}

export class PoseTracker {
  constructor() {
    this.side = null;
    this.wrist = null;
    this.angleVotes = [];
  }

  sample(landmarks, width, height, time) {
    if (landmarks?.length !== 33) return { reason: 'body' };
    const sides = SIDES.map((ids) => ids.map((id) => landmarks[id]));
    const torsoScores = sides.map(([shoulder, , , hip, knee]) =>
      usable(shoulder, .28) && usable(hip, .28)
        ? (shoulder.visibility ?? 1) + (hip.visibility ?? 1) + (usable(knee, .27) ? (knee.visibility ?? 1) / 3 : 0)
        : -1);
    if (!sides.some(([shoulder]) => usable(shoulder, .26))) return { reason: 'shoulder' };
    if (!sides.some(([, , , hip]) => usable(hip, .26))) return { reason: 'hip' };
    const best = Number(torsoScores[1] > torsoScores[0]);
    const side = this.side !== null && torsoScores[this.side] >= 0 && torsoScores[this.side] >= torsoScores[best] - .22 ? this.side : best;
    this.side = side;
    const near = sides[side];
    const far = sides[1 - side];
    const pixels = (point) => point && ({ ...point, x: point.x * width, y: point.y * height });
    const mixed = torsoScores[side] < 0;
    const shoulder = pixels(usable(near[0], .26) ? near[0] : far[0]);
    const hip = pixels(usable(near[3], .26) ? near[3] : far[3]);
    const torso = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y);
    if (torso < Math.min(width, height) * .075) return { reason: 'distance' };
    if (hip.y <= shoulder.y) return { reason: 'torso' };

    const lean = Math.atan2(Math.abs(shoulder.x - hip.x), hip.y - shoulder.y) * 180 / Math.PI;
    const knee = mixed ? null : pixels(usable(near[4], .30) ? near[4] : usable(far[4], .31) ? far[4] : null);
    let hipAngle = null;
    if (knee && knee.y > hip.y) {
      const thigh = Math.atan2(knee.x - hip.x, knee.y - hip.y);
      const trunk = Math.atan2(shoulder.x - hip.x, shoulder.y - hip.y);
      hipAngle = Math.acos(Math.max(-1, Math.min(1, Math.cos(thigh - trunk)))) * 180 / Math.PI;
    }
    if (!mixed && usable(far[0], .29) && usable(far[3], .30)) {
      const shoulderSpread = Math.abs(shoulder.x - far[0].x * width) / torso;
      const hipSpread = Math.abs(hip.x - far[3].x * width) / torso;
      const shoulderDepth = Math.abs(near[0].z - far[0].z) * width / torso;
      const hipDepth = Math.abs(near[3].z - far[3].z) * width / torso;
      const sameDepth = shoulderDepth < shoulderSpread * .62 && hipDepth < hipSpread * .72;
      // A side-on hinge can look wide when the estimated torso shortens.
      // Require both depth cues to agree before vetoing the width test.
      const strongProfile = shoulderDepth > shoulderSpread * 1.5 && hipDepth > hipSpread * 1.5;
      const wideProfile = shoulderSpread > .64 && hipSpread > .39 && !strongProfile;
      const shallowDepth = sameDepth && shoulderSpread > .51 && hipSpread > .32;
      this.angleVotes.push([time, wideProfile || shallowDepth]);
    }
    // At 4–5 fps keep one previous vote, without stretching the normal
    // smoothing window or carrying votes over a long tracking gap.
    this.angleVotes = this.angleVotes.filter(([at], i, votes) =>
      time - at < 220 || (i >= votes.length - 2 && time - at <= 300));
    const front = this.angleVotes.length >= 2 && this.angleVotes.filter(([, forward]) => forward).length / this.angleVotes.length >= .55;
    const selectedWrist = usable(near[2], .35) ? near[2]
      : usable(far[2], .36) ? far[2]
      : usable(near[2], .25) ? near[2]
      : usable(far[2], .28) ? far[2] : null;
    const wristObserved = Boolean(selectedWrist);
    if (wristObserved) this.wrist = { point: selectedWrist, time };
    const traceableWrist = selectedWrist ?? (this.wrist && time - this.wrist.time <= 145 ? this.wrist.point : null);
    const wrist = pixels(traceableWrist);
    const points = [shoulder, pixels(near[1]), wrist, hip, knee, pixels(near[5])];
    if (front) return { reason: 'angle', pose: { points, side, sideways: false } };
    if (!wrist) return { reason: 'wrist', pose: { points, side, sideways: true }, incomplete: true };

    const reach = Math.abs(wrist.x - shoulder.x) / torso;
    const handHeight = (wrist.y - shoulder.y) / torso;
    const bottom = wrist.y > hip.y - .19 * torso && reach < 1.42 &&
      lean >= 24 && (hipAngle === null || hipAngle <= 153) && (wristObserved || lean >= 29);
    const setup = bottom || (wristObserved && wrist.y > hip.y - .22 * torso &&
      ((lean >= 18 && (hipAngle ?? 150) <= 160 && reach < 1.50) || (reach < .40 && handHeight > .95)));
    const upright = lean <= (hipAngle === null ? 21 : 23) && (hipAngle === null || hipAngle >= 151);
    const pose = { points, side, sideways: true, bottom, setup, upright, reach, height: handHeight, lean, hipAngle, wristObserved, partial: hipAngle === null };
    return { reason: wristObserved ? (hipAngle === null ? 'partial' : 'ready') : 'recovering', pose };
  }
}

export function restoreLandmarks(landmarks, viewport) {
  if (!landmarks || !viewport) return landmarks;
  const { x, y, width, height } = viewport;
  return landmarks.map((point) => ({
    ...point,
    x: (point.x - x) / width,
    y: (point.y - y) / height,
    z: point.z / width
  }));
}

