export const Safety = Object.freeze({
  READY:'READY', CALIBRATING:'CALIBRATING', ACTIVE:'ACTIVE',
  LOW_CONFIDENCE:'LOW_CONFIDENCE', TRACKING_LOST:'TRACKING_LOST',
  REST_REQUIRED:'REST_REQUIRED', USER_PAUSED:'USER_PAUSED', SAFETY_STOP:'SAFETY_STOP'
});

export class Guardian {
  state = Safety.READY;
  lastFrame = -Infinity;
  lastGood = -Infinity;
  stableFrom = null;
  recoveryAt = null;
  minRest = 9000;

  get locked() {
    return [Safety.READY, Safety.REST_REQUIRED, Safety.USER_PAUSED, Safety.SAFETY_STOP].includes(this.state);
  }

  calibrate() {
    if (this.state === Safety.SAFETY_STOP) return;
    this.state = Safety.CALIBRATING;
    this.lastFrame = this.lastGood = -Infinity;
    this.stableFrom = null;
    this.recoveryAt = null;
  }

  observe(observation, time) {
    if (this.locked) return this.state;
    this.lastFrame = time;
    if (!observation.trusted) {
      this.stableFrom = null;
      this.state = time - this.lastGood > 900 ? Safety.TRACKING_LOST : Safety.LOW_CONFIDENCE;
      return this.state;
    }
    this.lastGood = time;
    const steadyEnough = this.state === Safety.ACTIVE || observation.ready;
    if (!steadyEnough) {
      this.stableFrom = null;
      return this.state;
    }
    this.stableFrom ??= time;
    if (time - this.stableFrom >= 450 && this.state !== Safety.ACTIVE) {
      this.state = Safety.ACTIVE;
      this.recoveryAt = time;
    }
    return this.state;
  }

  watchdog(time) {
    if (!this.locked && time - this.lastFrame > 750) {
      this.state = Safety.TRACKING_LOST;
      this.stableFrom = null;
    }
    return this.state;
  }

  admits(action, time) {
    return this.state === Safety.ACTIVE && action.validity === 'confirmed' &&
      action.trackingStatus === 'observed' && action.safetyStatus === Safety.ACTIVE &&
      Number.isFinite(action.timestamp) && action.timestamp >= this.recoveryAt &&
      action.timestamp <= time && time - action.timestamp <= 350 &&
      time - this.lastGood <= 350;
  }

  rest(time, duration) {
    if (this.state === Safety.SAFETY_STOP) return;
    this.state = Safety.REST_REQUIRED;
    this.restUntil = time + Math.max(this.minRest, duration);
  }

  canResume(time) {
    return this.state === Safety.REST_REQUIRED && time >= this.restUntil;
  }

  pause() {
    if (this.state !== Safety.SAFETY_STOP) this.state = Safety.USER_PAUSED;
  }

  stop() { this.state = Safety.SAFETY_STOP; }
}
