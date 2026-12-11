import { Combat, skills } from './combat.mjs';
import { Safety } from './safety.mjs';
import { MotionEngine, restPose } from './motion.mjs';
import { LocalCamera } from './camera.mjs';
import { ForestRenderer } from './world.mjs';
import { Soundscape } from './audio.mjs';

const $=id=>document.getElementById(id);
const show=(id,yes)=>{$(id).hidden=!yes;};
const update=(id,text)=>{if($(id).textContent!==text)$(id).textContent=text;};
const visibleDebug=new URL(location.href).searchParams.get('debug')==='1';
const world=new ForestRenderer($('world'));
const sound=new Soundscape();
const motion=new MotionEngine();
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
const qualityLevels=['performance','balanced','high','ultra'];
let combat=null, sensor='off', latest=null, isPreview=false, activePress=null, simId=0;
let displayKey='', lastFeedback=null, lastPerformanceAt=performance.now(), lastRenderAt=0;
let cameraState='idle', startup=0, viewToken=0, victorySaved=false;
const stats={renders:0, samples:0, renderMs:[], captureResponse:[], feedbackMs:[], sampleMs:[]};
let observationPaint=null, eventPaint=null;
const theme=()=>!combat?'intro':combat.state==='rest'?'rest':combat.state==='victory'?'victory':combat.stageIndex?'boss':'combat';

function record(list,value) {
  list.push(value);
  if(list.length>600)list.shift();
}
function p95(list) {
  if(!list.length)return '—';
  const sorted=[...list].sort((a,b)=>a-b);
  return String(Math.round(sorted[Math.ceil(.95*sorted.length)-1]))+' ms';
}
function persist() {
  if(victorySaved || combat.mode!=='camera')return;
  victorySaved=true;
  try {
    const key='kettle-quest-progress-v1';
    const old=JSON.parse(localStorage.getItem(key)||'null');
    const experience=old?.version===1&&Number.isFinite(old.experience)?old.experience:0;
    localStorage.setItem(key,JSON.stringify({version:1,experience:experience+40,forestRestored:true}));
  } catch { /* victory remains available without persistent storage */ }
}
function setSensor(state) {
  sensor=state;
  update('sensor',combat?.mode==='simulation'?'模拟模式':{
    off:'相机关闭',request:'等待相机授权',loading:'相机已开启 · 初始化',live:'相机开启'
  }[state]);
  $('sensor').classList.toggle('live',state==='live');
}
function preview(enabled) {
  isPreview=enabled;
  $('sensorVideo').classList.toggle('preview',enabled);
  $('preview').setAttribute('aria-pressed',String(enabled));
  update('preview',enabled?'关闭预览并校准':'打开校准预览');
}
function endCamera() {
  startup++;
  preview(false);
  camera.stop();
  setSensor('off');
}
const camera=new LocalCamera($('sensorVideo'),receive,status=>{
  if(status==='live')cameraState='live';
  if(status==='ended'){
    cameraState='failed';
    pauseGame();
    sound.speak('camera-stop','相机画面中断。请停止动作，安全放下壶铃。',5);
    return;
  }
  setSensor(status);
});

function resetMotion() {
  motion.reset();
  latest=null;
  observationPaint=null;
  activePress=null;
}
async function enableCamera() {
  const run=++startup;
  cameraState='loading';
  try {
    await camera.start();
    if(run===startup&&sensor==='live')cameraState='live';
  } catch {
    if(run!==startup)return;
    endCamera();
    cameraState='failed';
    announce(true);
  }
}
function begin(mode) {
  endCamera();
  lastFeedback=null;
  resetMotion();
  void sound.unlock().then(()=>sound.theme(theme()));
  combat=new Combat(mode);
  victorySaved=false;
  cameraState='idle';
  combat.begin();
  viewToken++;
  setSensor('off');
  if(mode==='camera')void enableCamera();
  else {
    activateSimulation(performance.now());
    sound.speak('sim-start','模拟试玩。按住蓄力，松开释放技能。',3,0);
  }
  announce(true);
}
function activateSimulation(now) {
  // Synthetic mode is deliberately its own input source and never updates the real save.
  combat.observe({trusted:true,ready:true},now-460);
  combat.observe({trusted:true,ready:true},now);
}

function receive(raw,width,height,captured,completed) {
  if(!combat||combat.mode!=='camera')return;
  stats.samples++;
  record(stats.sampleMs,completed-captured);
  if(!['calibration','combat'].includes(combat.state))return;
  const sample=motion.read(raw,width,height,captured,combat.move);
  if(completed-captured>290 || isPreview) {
    sample.ready=false;
    sample.trusted=false;
  }
  const status=combat.observe(sample,completed);
  if(status===Safety.ACTIVE && sample.trusted) {
    latest=sample;
    observationPaint??=captured;
  } else latest=null;
  const action=motion.confirm(sample,status);
  if(action?.correction){
    const lines={hinge:'后摆时髋部向后。',low:'保持控制，前摆到胸口高度。',overhead:'控制摆动高度，不用举过头。',finish:'保持稳定，前摆时站直。'};
    if(lines[action.correction]){
      lastFeedback={expires:completed+4000,text:lines[action.correction]};
      sound.speak(action.correction,lines[action.correction],4);
    }
  } else if(action) {
    apply(action,completed);
    if(action.pace==='fast')sound.speak('pace','按照自己的稳定节奏完成动作，不需要着急。',4,12000);
  }
}
function apply(action,now) {
  const result=combat.apply(action,now);
  if(!result) return;
  eventPaint=now;
  world.hit(result,skills[result.move].accent);
  const hit=$('feedback');
  hit.hidden=false;
  hit.textContent='−'+result.damage;
  hit.style.animation='none';
  void hit.offsetWidth;
  hit.style.animation='';
  const token=++viewToken;
  setTimeout(()=>{if(token===viewToken)hit.hidden=true;},900);
  sound.skill(result.move,combat.state==='victory');
  if(combat.state==='victory'){
    endCamera();
    persist();
    sound.theme('victory');
    sound.speak('victory','森林的动能恢复了。先安全放下壶铃。',5,0);
  } else if(result.defeated){
    resetMotion();
    sound.theme('rest');
    const narration=combat.stageIndex===0?'前方就是森林守卫。':'荆棘护甲碎了，守卫的核心露出来了。';
    sound.speak('rest-'+combat.stageIndex,'先把壶铃安全放下，休息一下。'+narration,5,0);
  }
  announce(true);
}
function pauseGame() {
  if(!combat)return;
  combat.pause();
  endCamera();
  resetMotion();
  sound.stop();
  announce(true);
}
function safeStop() {
  if(!combat)return;
  combat.stop();
  endCamera();
  resetMotion();
  sound.stop();
  sound.speak('manual-stop','本次训练已停止。请安全放下壶铃。',5,0);
  announce(true);
}
function returnHome() {
  endCamera();
  resetMotion();
  sound.stop();
  combat=null;
  lastFeedback=null;
  $('feedback').hidden=true;
  displayKey='';
  announce(true);
  $('start').focus();
}
function advance() {
  if(!combat)return;
  void sound.unlock();
  if(combat.state==='paused') {
    combat.resume();
    if(combat.mode==='camera')void enableCamera();
    else if(combat.state==='calibration')activateSimulation(performance.now());
  } else if(combat.state==='rest') {
    const time=performance.now();
    if(!combat.advance(time))return;
    lastFeedback=null;
    resetMotion();
    if(combat.mode==='simulation')activateSimulation(time);
    else if(sensor!=='live')void enableCamera();
  } else if(combat.state==='calibration'&&cameraState==='failed')void enableCamera();
  sound.theme(theme());
  announce(true);
}
function openPanel(label,title,text,{button=null,preview:allowPreview=false,restart=false,summary=false}={}) {
  show('panel',true);
  update('panelEyebrow',label);
  update('panelTitle',title);
  update('panelText',text);
  show('continue',!!button);
  if(button)update('continue',button);
  show('preview',allowPreview);
  show('restart',restart);
  show('summary',summary);
}
function resultSummary() {
  const seconds=Math.round(combat.trainingMs/1000);
  const sim=combat.mode==='simulation';
  const data=[
    [sim?'模拟动作':'有效动作',String(combat.total)],
    [sim?'模拟战斗时间':'有效追踪时间',Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'],
    ['奖励',sim?'模拟通关 · 不存档':'森林徽记 · 40 XP'],
    ['输入',sim?'模拟模式':'本地相机']
  ];
  $('summary').replaceChildren(...data.map(([label,value])=>{
    const group=document.createElement('div');
    const dt=document.createElement('dt');
    const dd=document.createElement('dd');
    dt.textContent=label;
    dd.textContent=value;
    group.append(dt,dd);
    return group;
  }));
}

function announce(force=false) {
  const state=combat?.state??'intro';
  const now=performance.now();
  const safe=combat?.guardian.state;
  const restSeconds=state==='rest'?Math.max(0,Math.ceil((combat.guardian.restUntil-now)/1000)):0;
  const key=[state,safe,combat?.stageIndex,combat?.hp,cameraState,sensor,restSeconds,lastFeedback?.expires>now].join('|');
  if(!force&&displayKey===key)return;
  const previousKey=displayKey;
  displayKey=key;
  $('game').dataset.state=state;
  show('intro',state==='intro');
  show('panel',false);
  show('enemyHud',state==='combat'||state==='rest');
  show('activeHud',state==='combat');
  show('pause',['combat','rest','calibration'].includes(state));
  show('stop',['combat','rest','calibration','paused'].includes(state));
  show('diagnostics',visibleDebug);
  show('recalibrate',combat?.mode==='camera'&&state==='combat');
  if(!combat)return;
  const sim=combat.mode==='simulation';
  const skill=skills[combat.move];
  if(state!=='calibration'&&isPreview)preview(false);
  if(state==='calibration'){
    const failed=cameraState==='failed';
    const text=failed?'相机没有准备好。你可以重连相机，或返回选择模拟试玩。':
      sensor==='loading'?'相机已开启。森林伙伴正在准备动作识别。':
      sensor==='live'?(isPreview?'调整站位后，关闭预览即可校准。':'空手侧身站稳，让肩、髋、手腕和腿部入镜。'):
      '允许访问相机后，站到摄像头侧面。';
    openPanel('新手引导',failed?'无法连接相机':'让战锤找到你',text,{button:failed?'重连相机':null,preview:sensor==='live',restart:failed});
  }
  if(state==='combat'){
    update('chapter',combat.stage.chapter);
    update('phase',combat.stageIndex?combat.stageIndex+' / 2':'试炼');
    update('enemyName',combat.stage.enemy+' · '+combat.stage.weakness);
    $('hp').style.transform='scaleX('+(combat.hp/combat.stage.hp)+')';
    document.querySelector('.health')?.setAttribute('aria-label',combat.hp+' / '+combat.stage.hp);
    update('ability',skill.skill);
    update('action',skill.name);
    update('combo',combat.combo>1?'连击 ×'+combat.combo:'');
    const lost=!sim&&safe!==Safety.ACTIVE;
    const cue=lost?'先停止动作。请调整站位，重新侧身站稳。':
      sim?'模拟动作会预览真实战斗与技能效果。':
      lastFeedback?.expires>now?lastFeedback.text:skill.instruction;
    update('cue',cue);
    show('simAction',sim);
    if(lost&&safe===Safety.TRACKING_LOST){
      sound.speak('lost','我暂时看不清你的动作。先停止动作，调整站位，再侧身站稳。',5,8500);
    } else if(safe===Safety.ACTIVE&&!previousKey.startsWith('combat|ACTIVE|'+combat.stageIndex+'|')){
      sound.speak('instruction-'+combat.stageIndex,skill.instruction,3,3500);
    }
  }
  if(state==='rest'){
    update('chapter',combat.stage.chapter);
    update('phase',combat.stageIndex?combat.stageIndex+' / 2':'试炼');
    update('enemyName',combat.stage.enemy+' · 已击破');
    $('hp').style.transform='scaleX(0)';
    openPanel('营火 · 恢复能量',combat.stageIndex===0?'守卫在林中等你':'荆棘护甲已破',
      (sim?'模拟休息。': '先安全放下壶铃，再按自己的节奏休息。')+
      (restSeconds?' '+restSeconds+' 秒后可以确认准备。':' 准备充分后再进入下一阶段。'),
      {button:restSeconds?null:'准备好了'});
  }
  if(state==='paused')openPanel('旅途暂停',cameraState==='failed'?'相机画面中断':'守卫会等你',
    '请先安全放下壶铃。确认环境清楚后，再继续。',{button:'继续冒险',restart:true});
  if(state==='stopped')openPanel('安全停止','本次冒险已停止','请安全放下壶铃。若感觉疼痛、头晕或不适，停止训练。',{restart:true});
  if(state==='victory'){
    openPanel(sim?'模拟通关':'第一章完成','森林重获生机','营火已经亮起来了。守卫再次守护这片森林。',{summary:true,restart:true});
    resultSummary();
  }
}
function frame(now){
  requestAnimationFrame(frame);
  if(combat?.mode==='camera'&&sensor==='live')combat.tick(now);
  if(combat?.mode==='simulation'&&combat.state==='combat')combat.observe({trusted:true,ready:true},now);
  let pose=null;
  if(combat?.state==='combat'&&combat.guardian.state===Safety.ACTIVE) {
    if(combat.mode==='camera'&&latest&&now-latest.time<360)pose=latest.pose;
    if(combat.mode==='simulation'&&activePress!==null){
      const amount=Math.min(1,(now-activePress)/480);
      pose={...restPose,bend:amount*(combat.move==='squat'?.39:.25),tilt:amount*(combat.move==='lift'?.78:.36),
        knee:amount,charge:amount,handY:combat.move==='squat'?-.12:-.62,handX:combat.move==='swing'?-.22:.44};
    }
  }
  const t=performance.now();
  if(world.render(now,pose,combat)){
    stats.renders++;
    if(lastRenderAt)record(stats.renderMs,now-lastRenderAt);
    lastRenderAt=now;
    if(observationPaint!==null&&pose){
      record(stats.captureResponse,performance.now()-observationPaint);
      observationPaint=null;
    }
    if(eventPaint!==null){
      record(stats.feedbackMs,performance.now()-eventPaint);
      eventPaint=null;
    }
  }
  if(now-lastPerformanceAt>2600){
    const auto=$('quality').value==='auto';
    const fps=stats.renders*1000/(now-lastPerformanceAt);
    const inference=stats.samples*1000/(now-lastPerformanceAt);
    const index=qualityLevels.indexOf(world.quality);
    if(auto&&index>0&&(fps<27 || (sensor==='live'&&inference<15&&stats.sampleMs.length>20))) world.setQuality(qualityLevels[index-1]);
    if(visibleDebug)update('metrics',[
      world.useFallback?'Canvas fallback':'WebGL',world.quality,Math.round(fps)+' render FPS',Math.round(inference)+' inference FPS',
      'Frame P95: '+p95(stats.renderMs),'Inference P95: '+p95(stats.sampleMs),
      'Frame accepted → render P95: '+p95(stats.captureResponse),
      'Event → render P95: '+p95(stats.feedbackMs)
    ].join('\n'));
    stats.renders=0;
    stats.samples=0;
    lastPerformanceAt=now;
  }
  if(performance.now()-t>120&&visibleDebug)console.info('Long game frame');
  announce();
}
function simDown(event) {
  if(!combat||combat.mode!=='simulation'||combat.state!=='combat'||activePress!==null)return;
  if(event?.pointerId!==undefined)$('simAction').setPointerCapture(event.pointerId);
  activePress=performance.now();
}
function simUp() {
  if(activePress===null||combat?.mode!=='simulation'||combat.state!=='combat')return;
  activePress=null;
  const now=performance.now();
  apply({id:'simulation-'+(++simId),source:'simulation',move:combat.move,confidence:null,phase:'complete',
    range:null,tempoMs:null,stability:null,formQuality:null,trackingStatus:'observed',validity:'confirmed',
    safetyStatus:Safety.ACTIVE,timestamp:now},now);
}
$('start').onclick=()=>begin('camera');
$('simulate').onclick=()=>begin('simulation');
$('pause').onclick=pauseGame;
$('stop').onclick=safeStop;
$('restart').onclick=returnHome;
$('continue').onclick=advance;
$('preview').onclick=()=>{ preview(!isPreview); resetMotion(); announce(true); };
$('recalibrate').onclick=()=>{
  if(combat?.mode!=='camera'||combat.state!=='combat')return;
  combat.state='calibration';
  combat.combo=0;
  combat.guardian.calibrate();
  resetMotion();
  preview(true);
  show('preferences',false);
  $('settings').setAttribute('aria-expanded','false');
  announce(true);
};
$('simAction').addEventListener('pointerdown',simDown);
$('simAction').addEventListener('pointerup',simUp);
$('simAction').addEventListener('pointercancel',()=>{activePress=null;});
$('simAction').addEventListener('click',event=>{if(event.detail===0){simDown();simUp();}});
$('settings').onclick=()=>{
  const opening=$('preferences').hidden;
  show('preferences',opening);
  $('settings').setAttribute('aria-expanded',String(opening));
};
$('quality').onchange=()=>world.setQuality($('quality').value==='auto'?'balanced':$('quality').value);
$('shake').checked=!reduceMotion;
$('shake').onchange=()=>{world.reduced=!$('shake').checked;};
$('music').onchange=()=>{sound.music=$('music').checked;void sound.unlock().then(()=>sound.theme(theme()));};
$('speech').onchange=()=>{sound.voice=$('speech').checked;if(!sound.voice)sound.cancelVoice();};
document.addEventListener('visibilitychange',()=>{if(document.hidden&&combat?.mode==='camera')pauseGame();});
window.addEventListener('pagehide',()=>{endCamera();sound.stop();});
setSensor('off');
announce(true);
requestAnimationFrame(frame);
