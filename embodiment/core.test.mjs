import test from 'node:test';
import assert from 'node:assert/strict';
import { Guardian, Safety } from './safety.mjs';
import { Combat } from './combat.mjs';
import { MotionEngine } from './motion.mjs';

const observed={trusted:true,ready:true};
const activate=(c,t=0)=>{
  c.begin();
  c.observe(observed,t);
  c.observe(observed,t+500);
};
const event=(c,id,t,extras={})=>({
  id,source:c.mode,move:c.move,trackingStatus:'observed',validity:'confirmed',
  safetyStatus:Safety.ACTIVE,timestamp:t,...extras
});
test('guardian abstains immediately, detects frozen frames, and requires a new steady pose',()=>{
  const g=new Guardian();
  g.calibrate();
  assert.equal(g.observe(observed,0),Safety.CALIBRATING);
  assert.equal(g.observe(observed,480),Safety.ACTIVE);
  const c=new Combat('camera');
  assert.equal(g.admits(event(c,'1',490),490),true);
  assert.equal(g.observe({trusted:false},520),Safety.LOW_CONFIDENCE);
  assert.equal(g.admits(event(c,'2',521),521),false);
  assert.equal(g.watchdog(1400),Safety.TRACKING_LOST);
  assert.equal(g.observe({...observed,ready:false},1450),Safety.TRACKING_LOST);
  assert.equal(g.observe(observed,1500),Safety.TRACKING_LOST);
  assert.equal(g.observe(observed,1960),Safety.ACTIVE);
  assert.equal(g.admits(event(c,'stale',1500),1960),false);
  assert.equal(g.admits(event(c,'future',2040),2000),false);
  g.stop();
  g.calibrate();
  assert.equal(g.state,Safety.SAFETY_STOP);
});
test('combat rejects stale, wrong, unseen, invalid and duplicate events without damage',()=>{
  const c=new Combat('camera');
  activate(c);
  for(const [id,extra] of [['move',{move:'squat'}],['hidden',{trackingStatus:'occluded'}],
    ['invalid',{validity:'abstain'}],['sim',{source:'simulation'}],['unsafe',{safetyStatus:Safety.LOW_CONFIDENCE}]]){
    assert.equal(c.apply(event(c,id,510,extra),510),null,id);
  }
  assert.equal(c.apply(event(c,'old',100),510),null);
  assert.notEqual(c.apply(event(c,'1',520),520),null);
  assert.equal(c.apply(event(c,'1',520),520),null);
  c.pause();
  assert.equal(c.apply(event(c,'2',530),530),null);
  assert.equal(c.total,1);
});
test('opening encounter, required rest, two boss phases and victory are gated in order',()=>{
  const c=new Combat('simulation');
  activate(c);
  let now=600,sequence=1;
  for(const [move,count] of [['lift',3],['squat',3],['swing',4]]){
    assert.equal(c.move,move);
    for(let n=0;n<count;n++){
      c.observe(observed,now);
      assert.ok(c.apply(event(c,'sim-'+sequence++,now),now));
      now+=60;
    }
    if(move==='swing')break;
    assert.equal(c.state,'rest');
    assert.equal(c.advance(now),false);
    assert.equal(c.apply(event(c,'rest',now),now),null);
    c.pause();
    c.resume();
    assert.equal(c.state,'rest');
    now+=10000;
    assert.equal(c.advance(now),true);
    activate(c,now);
    now+=600;
  }
  assert.equal(c.state,'victory');
  assert.equal(c.total,10);
  assert.equal(c.apply(event(c,'late',now),now),null);
});
const shapes={
  stand:[[.45,.25],[.50,.34],[.45,.46],[.45,.65],[.45,.85]],
  squat:[[.48,.43],[.52,.50],[.43,.60],[.59,.61],[.57,.86]],
  lift:[[.56,.38],[.53,.61],[.38,.47],[.48,.64],[.45,.83]],
  shallow:[[.47,.32],[.49,.40],[.45,.51],[.48,.69],[.45,.89]]
};
function landmarks(name,occluded=false,mirror=false){
  const raw=Array(33).fill(null);
  if(!shapes[name])return raw;
  [11,15,23,25,27].forEach((id,i)=>{
    const [x,y]=shapes[name][i];
    if(!occluded||id!==15)raw[id]={x:mirror?1-x:x,y,z:0,visibility:.93};
  });
  return raw;
}
for(const move of ['lift','squat'])test(move+' telegraphs motion, confirms one cycle, and rejects a broken return',()=>{
  const m=new MotionEngine();
  let t=0;
  const hold=(shape,count=5,hidden=false,mirror=false)=>{
    const passing=[];
    for(let i=0;i<count;i++){
      const sample=m.read(landmarks(shape,hidden,mirror),640,640,t,move);
      if(shape===move&&!hidden)assert.ok(sample.pose.charge>.2);
      const act=m.confirm(sample,sample.trusted?Safety.ACTIVE:Safety.LOW_CONFIDENCE);
      if(act)passing.push(act);
      t+=45;
    }
    return passing;
  };
  assert.deepEqual(hold('stand'),[]);
  assert.deepEqual(hold('shallow').concat(hold('stand')),[]);
  assert.deepEqual(hold(move).concat(hold('stand',5,true),hold('stand')),[]);
  assert.equal(hold(move).concat(hold('stand')).length,1);
  assert.deepEqual(hold('stand',30),[]);
  assert.equal(hold(move,5,false,true).concat(hold('stand',5,false,true)).length,1);
  const other=move==='lift'?'squat':'lift';
  assert.deepEqual(hold(other).concat(hold('stand')),[]);
});
