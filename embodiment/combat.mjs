import { Guardian, Safety } from './safety.mjs';

export const skills = Object.freeze({
  lift: { name:'壶铃硬拉', skill:'泰坦苏醒', accent:[1,.64,.30], base:34,
    instruction:'侧身站稳。掌控硬拉，起身后释放泰坦苏醒。' },
  squat: { name:'杯式深蹲', skill:'大地震击', accent:[.64,.91,.52], base:35,
    instruction:'将壶铃稳定抱在胸前。下蹲展开护盾，站稳后震开荆棘护甲。' },
  swing: { name:'双手壶铃摆动', skill:'奥术冲击', accent:[.42,.89,1], base:28,
    instruction:'侧身站稳。向后蓄力，摆至胸口高度，然后自然回摆。' }
});
const stages = Object.freeze([
  { move:'lift', enemy:'巡林兽', hp:96, chapter:'营火试炼', weakness:'力量破击' },
  { move:'squat', enemy:'森林守卫', hp:100, chapter:'守卫 · 荆棘之甲', weakness:'大地震击' },
  { move:'swing', enemy:'森林守卫', hp:106, chapter:'守卫 · 暴露的核心', weakness:'奥术冲击' }
]);

export class TrainingDirector {
  losses = 0;
  rest(base) { return base + Math.min(this.losses, 3) * 2000; }
  noteLoss() { this.losses++; }
}

export class Combat {
  guardian = new Guardian();
  director = new TrainingDirector();
  state = 'intro';
  stageIndex = 0;
  hp = stages[0].hp;
  total = 0;
  combo = 0;
  accepted = new Set();
  trainingMs = 0;
  lastTrainingAt = null;
  stageReps = 0;
  get stage() { return stages[this.stageIndex]; }
  get move() { return this.stage.move; }

  constructor(mode) {
    if (!['camera','simulation'].includes(mode)) throw new TypeError('Unknown input mode');
    this.mode = mode;
  }

  begin() {
    if (this.state !== 'intro') return;
    this.state = 'calibration';
    this.guardian.calibrate();
  }

  observe(observation, time) {
    const previous = this.guardian.state;
    const state = this.guardian.observe(observation,time);
    if (previous === Safety.ACTIVE && state !== Safety.ACTIVE) this.combo = 0;
    if (state === Safety.TRACKING_LOST && previous !== state) this.director.noteLoss();
    if (state === Safety.ACTIVE && this.state === 'calibration') this.state = 'combat';
    this.tick(time, false);
    return state;
  }

  tick(time, checkFrames = true) {
    const previous = this.guardian.state;
    const state = checkFrames ? this.guardian.watchdog(time) : previous;
    if (state === Safety.TRACKING_LOST && previous !== state) {
      this.director.noteLoss();
      this.combo = 0;
    }
    if (this.state === 'combat' && state === Safety.ACTIVE) {
      if (this.lastTrainingAt !== null) this.trainingMs += Math.max(0,Math.min(250,time-this.lastTrainingAt));
      this.lastTrainingAt = Math.max(this.lastTrainingAt ?? time,time);
    } else this.lastTrainingAt = null;
    return state;
  }

  apply(action, time) {
    if (this.state !== 'combat' || action.move !== this.move || action.source !== this.mode ||
        !action.id || this.accepted.has(action.id) || !this.guardian.admits(action,time)) return null;
    if (this.total >= 14 || this.stageReps >= 6) {
      this.stop();
      return null;
    }
    this.accepted.add(action.id);
    this.total++;
    this.stageReps++;
    this.combo = Math.min(3,this.combo+1);
    // Only validated stage criteria enter this release. Confidence, speed, and weight have no damage multiplier.
    const damage = Math.round(skills[this.move].base * (1 + .05 * (this.combo-1)));
    this.hp = Math.max(0,this.hp-damage);
    const result = { damage, defeated:this.hp===0, move:this.move, time, source:this.mode };
    if (result.defeated) {
      this.combo = 0;
      if (this.stageIndex === stages.length-1) {
        this.state = 'victory';
        this.guardian.stop();
      } else {
        this.state = 'rest';
        this.guardian.rest(time,this.director.rest(9000));
      }
    }
    return result;
  }

  advance(time) {
    if (this.state !== 'rest' || !this.guardian.canResume(time)) return false;
    this.stageIndex++;
    this.hp = this.stage.hp;
    this.stageReps = 0;
    this.state = 'calibration';
    this.guardian.calibrate();
    return true;
  }

  pause() {
    if (!['calibration','combat','rest'].includes(this.state)) return;
    this.priorState = this.state;
    this.guardian.pause();
    this.state = 'paused';
    this.combo = 0;
  }

  resume() {
    if (this.state !== 'paused') return;
    if (this.priorState === 'rest') {
      this.state = 'rest';
      this.guardian.state = Safety.REST_REQUIRED;
    } else {
      this.state = 'calibration';
      this.guardian.calibrate();
    }
  }

  stop() { this.guardian.stop(); this.state = 'stopped'; }
}
