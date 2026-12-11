import { SwingCoach } from './coach.mjs';
import { PoseTracker } from './tracking.mjs';
import { startPoseEngine, bounded } from './vision.mjs';
import { classifyLift, LiftCycle } from './quest-motion.mjs';

const quests = [
  { move:'lift', exercise:'壶铃硬拉', cue:'髋往后坐，再站直。', goal:3 },
  { move:'squat', exercise:'杯式深蹲', cue:'把壶铃抱在胸前，下蹲后站直。', goal:3 },
  { move:'swing', exercise:'双手壶铃摆动', cue:'侧身站稳，后摆，再摆到胸口高度。', goal:5 }
];
const numbers = ['第一关', '第二关', '第三关'];
const byId = id => document.getElementById(id);
const video = byId('cameraFeed');
const arena = byId('arena');
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', {alpha:false});
const swing = new SwingCoach();
let tracker = new PoseTracker();
const lift = new LiftCycle();
let stage = 0, reps = 0, stars = 0, mode = null;
let finished = false, complete = false, stream = null, engine = null, timer = null, generation = 0;
const route = [...byId('route').children];
const current = () => quests[stage];

function say(text) {
  if (byId('status').textContent !== text) byId('status').textContent = text;
}

function draw() {
  const quest = current();
  byId('stageNumber').textContent = complete ? '路线通关' : numbers[stage];
  byId('exercise').textContent = complete ? '远征完成！' : quest.exercise;
  byId('directive').textContent = complete ? '草原路线的三颗星都到手了。' : quest.cue;
  byId('points').textContent = `✦ ${stars} / ${quests.length}`;
  byId('score').textContent = reps;
  byId('goal').textContent = `/ ${quest.goal}`;
  byId('scoreHUD').hidden = !mode || complete;
  arena.dataset.motion = quest.move;
  arena.classList.toggle('reward', finished);
  byId('modeLabel').textContent = mode === 'tap' ? '点按试玩' : mode === 'camera' ? '相机挑战' : '选择体验方式';
  byId('startActions').hidden = Boolean(mode) || finished;
  byId('manual').hidden = mode !== 'tap' || finished;
  byId('next').hidden = !finished || complete;
  byId('next').textContent = stage === quests.length - 1 ? '查看挑战结果 →' : '下一关 →';
  byId('restart').hidden = !complete;
  byId('ticks').hidden = complete;
  byId('ticks').replaceChildren(...Array.from({length:quest.goal}, (_, i) => {
    const item = document.createElement('i');
    item.classList.toggle('filled', i < reps);
    return item;
  }));
  route.forEach((item, i) => {
    item.classList.toggle('done', i < stars);
    item.querySelector('span').textContent = i < stars ? '✓' : i + 1;
    if (i === stage && !complete) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
}

function resetMotion() {
  lift.reset();
  tracker = new PoseTracker();
  swing.clearCycle();
  swing.count = 0;
}

function addRep() {
  if (!mode || finished) return;
  reps++;
  if (reps >= current().goal) {
    finished = true;
    stars++;
    if (stage === quests.length - 1) stopCapture();
    say('这一关完成！获得一颗星。');
  } else {
    say(`完成 ${reps} 次，还差 ${current().goal - reps} 次。`);
  }
  draw();
  if (finished) byId('next').focus();
}

function stopCapture() {
  generation++;
  clearTimeout(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  video.hidden = true;
  byId('stopCamera').hidden = true;
  engine?.close();
  engine = null;
}

async function sampleFrame(token) {
  if (token !== generation) return;
  if (video.readyState >= 2 && video.videoWidth && !finished) {
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const now = performance.now();
    try {
      ctx.drawImage(video, 0, 0, width, height);
      const landmarks = await bounded(Promise.resolve(engine.sample(canvas, now)), 3800, 'pose frame stalled');
      if (token !== generation) return;
      const tracked = tracker.sample(landmarks, width, height, now);
      const move = current().move;
      if (move === 'swing') {
        const outcome = swing.update(tracked.incomplete ? null : tracked.pose, now);
        if (outcome?.type === 'rep') addRep();
        else if (outcome?.type === 'cue') {
          const correction = {hinge:'后摆时让髋部向后坐。', low:'前摆到胸前。', overhead:'前摆收在胸肩高度。', finish:'前摆时把身体站直。'};
          say(correction[outcome.cue] ?? current().cue);
        } else if (!tracked.pose?.sideways) say('请侧身，让肩、髋和手腕入镜。');
        else if (!reps) say(current().cue);
      } else {
        const position = tracked.pose?.sideways ? classifyLift(landmarks, width, height, move) : null;
        if (lift.sample(position, now)) addRep();
        else if (!position) say('请侧身，让肩、髋、膝和手腕入镜。');
        else if (!reps) say(lift.stage === 'stand' ? '先侧身站直。' : current().cue);
      }
    } catch {
      if (token === generation) {
        stopCapture();
        mode = null;
        say('画面已中断。请重新打开相机，或点按试玩。');
        draw();
      }
      return;
    }
  }
  if (token === generation) timer = setTimeout(() => void sampleFrame(token), 48);
}

byId('demo').onclick = () => {
  mode = 'tap';
  say('点按「模拟一次动作」开始。');
  draw();
  byId('manual').focus();
};
byId('manual').onclick = addRep;
byId('camera').onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !ctx) {
    say('此浏览器无法打开相机。你可以点按试玩。');
    return;
  }
  const token = ++generation;
  byId('camera').disabled = byId('demo').disabled = true;
  say('请允许访问相机。');
  try {
    const request = navigator.mediaDevices.getUserMedia({video:{facingMode:'user', width:{ideal:640}, height:{ideal:480}},audio:false});
    try { stream = await bounded(request, 20000, 'camera permission timed out'); }
    catch (error) {
      void request.then(late => late.getTracks().forEach(track => track.stop()), () => {});
      throw error;
    }
    if (token !== generation) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
      return;
    }
    video.srcObject = stream;
    await bounded(video.play(), 8000, 'no camera video');
    if (token !== generation) return;
    video.hidden = false;
    if (window.matchMedia('(max-width: 680px)').matches) arena.scrollIntoView({block:'start'});
    say('请侧身站进画面。');
    const compatibility = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const poseEngine = await startPoseEngine({compatibility});
    if (token !== generation) { poseEngine.close(); return; }
    engine = poseEngine;
    mode = 'camera';
    resetMotion();
    byId('stopCamera').hidden = false;
    draw();
    void sampleFrame(token);
  } catch {
    if (token === generation) {
      stopCapture();
      mode = null;
      say('相机或动作识别暂时不可用。你可以点按试玩。');
      draw();
    }
  } finally {
    byId('camera').disabled = byId('demo').disabled = false;
  }
};
byId('stopCamera').onclick = () => {
  stopCapture();
  mode = null;
  say('相机已关闭。可以重新开启或切换到点按试玩。');
  draw();
  byId(finished ? 'next' : 'camera').focus();
};
byId('next').onclick = () => {
  if (!finished) return;
  if (stage === quests.length - 1) {
    stopCapture();
    complete = true;
    say('营地、石坡和山风关卡全部完成。');
  } else {
    stage++;
    finished = false;
    reps = 0;
    resetMotion();
    say(mode === 'tap' ? '点按模拟下一关的动作。' : '准备好后开始这一关。');
  }
  draw();
  if (complete) byId('restart').focus();
  else if (mode === 'tap') byId('manual').focus();
  else if (!mode) byId('camera').focus();
};
byId('restart').onclick = () => {
  stopCapture();
  stage = reps = stars = 0;
  finished = complete = false;
  mode = null;
  resetMotion();
  say('可直接点按试玩。用相机挑战时请侧身，让肩、髋、膝和手腕入镜。');
  draw();
  byId('demo').focus();
};
window.addEventListener('pagehide', stopCapture);
draw();
