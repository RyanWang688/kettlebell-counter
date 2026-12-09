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
    this.lastRepAt = null;
    this.cadence = null;
    this.cadenceStreak = 0;
  }

  update(pose, now) {
    if (this.lastFrame !== null && now - this.lastFrame > 255) this.clearCycle();
    if (!pose) return null;
    if (!pose.sideways) {
      this.offAngleSince ??= now;
      if (now - this.offAngleSince >= 135) this.clearCycle();
      this.lastRepAt = null;
      this.lastOffAngle = now;
      return null;
    }
    this.offAngleSince = null;
    this.lastFrame = now;
    if (!this.attempt) {
      this.setupSince = pose.setup ? this.setupSince ?? now : null;
      const observedBackswing = pose.bottom && pose.wristObserved === true && pose.lean >= 29;
      if (observedBackswing || (this.setupSince !== null && now - this.setupSince >= 20)) {
        this.attempt = {
          startedAt: now, bottomAt: now, hinge: pose.bottom, peak: Infinity, partial: Boolean(pose.partial),
          peakAt: now, topSince: null, extension: false
        };
      }
      return null;
    }

    const swing = this.attempt;
    swing.partial ||= Boolean(pose.partial);
    if (swing.peak === Infinity && pose.setup) {
      swing.bottomAt = now;
      swing.hinge ||= pose.bottom;
      return null;
    }
    if (now - swing.bottomAt > 3900) {
      this.attempt = null;
      this.setupSince = null;
      return null;
    }
    if (pose.wristObserved === false) return null;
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
      this.lastRepAt = null;
      if (this.lastOffAngle !== null && now - this.lastOffAngle < 1750) return { type: 'angle' };
      if (swing.partial && (cue === 'hinge' || cue === 'finish')) return { type: 'limited' };
      return { type: 'cue', cue };
    }
    // Measure complete cycles from the camera clock, excluding rest and reacquisition.
    const interval = now - (this.lastRepAt ?? -Infinity);
    const consecutive = swing.startedAt - (this.lastRepAt ?? -Infinity) < 1050 && interval < 4000;
    const cadence = consecutive && interval < 950 ? 'fast'
      : consecutive && interval > 2350 ? 'slow' : null;
    this.cadenceStreak = cadence && cadence === this.cadence ? this.cadenceStreak + 1 : 1;
    this.cadence = cadence;
    this.lastRepAt = now;

    const result = { type: 'rep', count: ++this.count };
    if (cadence && this.cadenceStreak >= 2) result.pace = cadence;
    return result;
  }
}

