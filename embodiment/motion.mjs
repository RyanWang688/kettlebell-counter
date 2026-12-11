import { PoseTracker } from '../tracking.mjs';
import { SwingCoach } from '../coach.mjs';
import { classifyLift, LiftCycle } from '../quest-motion.mjs';
import { Safety } from './safety.mjs';

const sides = [[11,13,15,23,25,27],[12,14,16,24,26,28]];
const bounded = (value,min,max) => Math.min(max,Math.max(min,value));
const observed = p => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  p.x > .015 && p.x < .985 && p.y > .015 && p.y < .985 && (p.visibility ?? 0) >= .38;
const jointAngle = (a,b,c) => {
  const dot = (a.x-b.x)*(c.x-b.x)+(a.y-b.y)*(c.y-b.y);
  return Math.acos(bounded(dot / (Math.hypot(a.x-b.x,a.y-b.y)*Math.hypot(c.x-b.x,c.y-b.y) || 1),-1,1));
};

export const restPose = Object.freeze({ bend:0, knee:0, tilt:0, handX:.29, handY:-.43, facing:1, charge:0 });
export class MotionEngine {
  sequence = 0;
  constructor() { this.reset(); }

  reset() {
    this.tracker = new PoseTracker();
    this.swing = new SwingCoach();
    this.lift = new LiftCycle();
    this.previous = restPose;
    this.lastTrusted = null;
    this.started = null;
    this.maxRange = 0;
  }

  read(landmarks,width,height,time,move) {
    const gap = this.lastTrusted !== null && time-this.lastTrusted > 300;
    if (gap) this.reset();
    const tracked = this.tracker.sample(landmarks,width,height,time);
    const pose = tracked.pose;
    const sample = { time, move, ready:false, trusted:false, confidence:0, pose:restPose, kind:null, tracked };
    if (!pose?.sideways || !pose.wristObserved || !landmarks) return sample;
    const points = sides[pose.side].map(i => landmarks[i]);
    const [shoulder,elbow,wrist,hip,knee,ankle] = points.map(p => observed(p) ? {x:p.x*width,y:p.y*height} : null);
    if (!shoulder || !wrist || !hip || (move !== 'swing' && (!knee || !ankle))) return sample;
    const length = Math.hypot(shoulder.x-hip.x,shoulder.y-hip.y);
    if (length < Math.min(width,height)*.075) return sample;
    const direction = wrist.x-hip.x;
    const facing = Math.abs(direction)>length*.2 ? Math.sign(direction) : this.previous.facing;
    const lean = Math.atan2((shoulder.x-hip.x)*facing,hip.y-shoulder.y);
    const kneeBend = knee && ankle ? Math.PI-jointAngle(hip,knee,ankle) : Math.max(0,lean*.62);
    const wristDepth = (wrist.y-shoulder.y)/length;
    const range = bounded((kneeBend/2.1+Math.max(0,lean)*.36),0,1);
    const handX = bounded(direction*facing/length,-.28,1.34);
    const armAngle = elbow ? jointAngle(shoulder,elbow,wrist) : null;
    sample.kind = move === 'swing' ? (pose.upright ? 'top' : pose.bottom ? 'bottom' : 'middle') :
      classifyLift(landmarks,width,height,move);
    if (!sample.kind) return sample;
    sample.ready = sample.kind === 'top';
    sample.trusted = true;
    sample.confidence = Math.min(...points.filter(observed).map(p=>p.visibility));
    sample.range = range;
    sample.pose = {
      bend:bounded(range*.48,0,.48), knee:bounded(kneeBend,0,2.05), tilt:bounded(lean,-.16,1.13),
      handX: move==='swing' && pose.bottom ? -.18 : handX, handY:bounded(-wristDepth,-1.15,.4),
      charge: move === 'swing' ? (pose.bottom ? 1 : bounded(pose.reach*.33,0,.7)) :
        bounded(range*1.45,0,1), facing, armAngle
    };
    this.previous = sample.pose;
    this.lastTrusted = time;
    return sample;
  }

  cancelCycle() {
    this.swing.clearCycle();
    this.lift.reset();
    this.started = null;
    this.maxRange = 0;
  }

  confirm(sample,state) {
    if (!sample.trusted || state !== Safety.ACTIVE) {
      this.cancelCycle();
      return null;
    }
    const { move, time, kind } = sample;
    if (kind === 'bottom') this.started ??= time;
    this.maxRange = Math.max(this.maxRange,sample.range);
    const swing = move === 'swing' ? this.swing.update(sample.tracked.pose,time) : null;
    const confirmed = move === 'swing' ? swing?.type === 'rep' : this.lift.sample(kind,time);
    if (swing?.type === 'cue') {
      this.started = null;
      this.maxRange = 0;
      return { correction:swing.cue };
    }
    if (!confirmed) return null;
    const tempoMs = this.started === null ? null : time-this.started;
    const range = this.maxRange;
    this.started = null;
    this.maxRange = 0;
    return {
      id:'camera-'+(++this.sequence), source:'camera', move,
      confidence:sample.confidence, phase:'complete', range, tempoMs,
      stability:null, formQuality:'validated-stage-criteria', trackingStatus:'observed',
      validity:'confirmed', safetyStatus:state, timestamp:time, pace:swing?.pace ?? null
    };
  }
}
