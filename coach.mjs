// Reference for chest-height hardstyle swings: Meigh et al. (2019), doi:10.1186/s13102-019-0130-z.
export const referencePace = Object.freeze({ target: 40, min: 35, max: 45 });

export class SwingCoach {
  constructor() {
    this.count = 0;
    this.clearCycle();
  }

  clearCycle() {
    this.lastObservedAt = null;
    this.frameMs = null;
    this.missingFrames = 0;
    this.offAngleSince = null;
    this.lastOffAngle = null;
    this.setupSince = null;
    this.attempt = null;
    this.clearCadence();
  }

  clearCadence() {
    this.lastRepAt = null;
    this.intervals = [];
  }

  update(pose, now) {
    const observed = pose?.sideways && pose.wristObserved !== false;
    const gap = now - (this.lastObservedAt ?? now);
    // At 5–7 fps one missed inference spans 286–400 ms. Estimate the
    // normal sample spacing from adjacent observations, never from a stall.
    const missed = this.missingFrames;
    if (observed && !missed && gap > 0 && gap <= 230) {
      this.frameMs = this.frameMs === null ? gap : .75 * this.frameMs + .25 * gap;
    }
    if (gap > 255) {
      const swing = this.attempt;
      // A brief stall can bridge only a verified backswing and top into a newly observed return.
      const observedReturn = observed && pose.height - swing?.peak > .22;
      const completeEvidence = swing?.hinge && swing.extension &&
        (this.lastOffAngle === null || this.lastOffAngle < swing.startedAt);
      const sparseSample = observed && pose.wristObserved === true && missed === 1 &&
        swing?.hinge && this.frameMs >= 120 && gap <= 2.25 * this.frameMs &&
        (this.lastOffAngle === null || this.lastOffAngle < swing.startedAt);
      const sparseRecovery = sparseSample && (!swing.extension ||
        (swing.observedTop && pose.upright && pose.reach >= .78 && pose.height <= .32));
      if (!(gap <= 420 && (sparseRecovery || (completeEvidence && (!pose || observedReturn))))) this.clearCycle();
    }
    this.missingFrames = observed ? 0 : this.missingFrames + 1;
    if (!pose) return null;
    if (!pose.sideways) {
      this.offAngleSince ??= now;
      if (now - this.offAngleSince >= 135) this.clearCycle();
      if (this.lastRepAt !== null) this.clearCadence();
      this.lastOffAngle = now;
      return null;
    }
    this.offAngleSince = null;
    if (!observed) return null;
    this.lastObservedAt = now;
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
    // Standing at rest with the wrist down is also a setup. Only a real
    // backswing may extend the lifetime of an already observed hinge.
    if (swing.peak === Infinity && pose.setup && (pose.bottom || !swing.hinge)) {
      swing.bottomAt = now;
      swing.hinge ||= pose.bottom;
      return null;
    }
    if (now - swing.bottomAt > 3900) {
      this.attempt = null;
      this.setupSince = null;
      return null;
    }
    if (swing.peak === Infinity && pose.setup) return null;
    if (pose.reach >= .45 && pose.height < .98 && pose.height < swing.peak - .025) {
      swing.peak = pose.height;
      swing.peakAt = now;
    }
    const extended = pose.upright && pose.reach > .53 && pose.height <= .61 && now - swing.bottomAt >= 125;
    // A fast swing can cross the entire top window in one sample. Require
    // a second real, extended arm observation on the way down in that case.
    const sparseTop = swing.topSince !== null && now - swing.topSince >= 60 &&
      now - swing.topSince <= 220 && !missed && swing.observedTop &&
      pose.wristObserved === true && pose.upright && pose.reach >= .72 &&
      pose.height <= .9 && pose.height - swing.peak > .22;
    if (sparseTop) swing.extension = true;
    swing.observedTop = extended && pose.wristObserved === true && pose.reach >= .78 &&
      pose.height <= .32 && swing.hinge;
    swing.topSince = extended ? swing.topSince ?? now : null;
    if (swing.topSince !== null && now - swing.topSince >= 24) swing.extension = true;

    const comingDown = pose.height - swing.peak > .22 && now - swing.peakAt >= 60;
    swing.descentSince = comingDown ? swing.descentSince ?? now : null;
    const backAtSetup = pose.setup && swing.peak < Infinity;
    // A flicker in wrist position can look like a return before the body reaches the top.
    const confirmedDescent = comingDown && (swing.extension || now - swing.descentSince >= 80);
    if (!confirmedDescent && !backAtSetup) return null;

    this.attempt = null;
    this.setupSince = pose.setup ? now : null;
    const cue = !swing.hinge ? 'hinge'
      : swing.peak < -.66 ? 'overhead'
      : swing.peak > .56 ? 'low'
      : !swing.extension ? 'finish' : null;
    if (cue) {
      this.clearCadence();
      if (this.lastOffAngle !== null && now - this.lastOffAngle < 1750) return { type: 'angle' };
      if (swing.partial && (cue === 'hinge' || cue === 'finish')) return { type: 'limited' };
      return { type: 'cue', cue };
    }
    // Use three recent complete intervals; restart after a rest, invalid swing or tracking loss.
    const interval = now - (this.lastRepAt ?? -Infinity);
    const consecutive = this.lastRepAt !== null && swing.startedAt - this.lastRepAt < 1050 && interval < 4000;
    if (consecutive) {
      if (this.intervals.length === 3) this.intervals.shift();
      this.intervals.push(interval);
    } else if (this.intervals.length) {
      this.clearCadence();
    }
    this.lastRepAt = now;

    const result = { type: 'rep', count: ++this.count };
    if (this.intervals.length === 3) {
      const median = [...this.intervals].sort((a, b) => a - b)[1];
      result.spm = Math.round(60000 / median);
      if (result.spm > referencePace.max) result.pace = 'fast';
      if (result.spm < referencePace.min) result.pace = 'slow';
    }
    return result;
  }
}
