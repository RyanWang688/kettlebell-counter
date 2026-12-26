import { SwingCoach } from './coach.mjs?v=apex1';
import { PoseTracker } from './tracking.mjs?v=route1';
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
let swing = new SwingCoach();
let tracker = new PoseTracker();
const lift = new LiftCycle();
let stage = 0, reps = 0, stars = 0, mode = null;
let finished = false, complete = false, stream = null, engine = null, timer = null, generation = 0;
let loading = false, cameraProgress = null;
let feedbackUntil = 0;
const introduction = byId('status').textContent;
const framing = '请侧身，让肩、髋、膝、脚踝和手腕入镜。';
const route = [...byId('route').children];
const current = () => quests[stage];

function say(text) {
  if (byId('status').textContent !== text) byId('status').textContent = text;
}

function draw() {
  const quest = current();
  const demo = mode === 'tap';
  const resume = !mode && (stage > 0 || reps > 0);
  byId('stageNumber').textContent = complete ? '路线通关' : numbers[stage];
  byId('exercise').textContent = complete ? '远征完成！' : quest.exercise;
  byId('directive').textContent = complete
    ? (demo ? '试玩完成，模拟次数不计入相机挑战。' : '相机挑战完成，三关全部通过。')
    : quest.cue;
  byId('points').textContent = `✦ ${stars} / ${quests.length}`;
  byId('score').textContent = reps;
  byId('goal').textContent = `/ ${quest.goal}`;
  byId('scoreHUD').hidden = complete || (!mode && !resume);
  arena.dataset.motion = quest.move;
  arena.classList.toggle('reward', finished);
  byId('modeLabel').textContent = loading ? (stream ? '准备识别中' : '等待授权')
    : demo ? '点按试玩' : mode === 'camera' ? '相机挑战' : resume ? '挑战已暂停' : '选择体验方式';
  byId('startActions').hidden = loading || Boolean(mode) || finished;
  byId('camera').textContent = resume ? '继续挑战' : '相机挑战';
  byId('demo').textContent = resume ? '另开试玩' : '点按试玩';
  byId('stopCamera').hidden = !loading && !stream;
  byId('stopCamera').textContent = loading && !stream ? '取消启动' : '关闭相机';
  byId('manual').hidden = !demo || finished;
  byId('exitDemo').hidden = !demo || complete;
  byId('restart').textContent = demo && cameraProgress ? '返回相机挑战' : '重新出发 ↻';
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
  feedbackUntil = 0;
  lift.reset();
  tracker = new PoseTracker();
  swing = new SwingCoach();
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
    feedbackUntil = performance.now() + 1600;
    say(`完成 ${reps} 次，还差 ${current().goal - reps} 次。`);
  }
  draw();
  if (finished) byId('next').focus();
}

function stopCapture() {
  generation++;
  loading = false;
  clearTimeout(timer);
  video.onerror = null;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  video.hidden = true;
  byId('stopCamera').hidden = true;
  engine?.close();
  engine = null;
}

function pauseCamera(message, focus = true) {
  stopCapture();
  mode = null;
  draw();
  say(message);
  if (focus) byId(finished ? 'next' : 'camera').focus();
}

async function sampleFrame(token, lastFrameAt = performance.now()) {
  if (token !== generation) return;
  if (finished) return;
  if (video.readyState >= 2 && video.videoWidth && !video.paused && !stream.getVideoTracks()[0]?.muted) {
    lastFrameAt = performance.now();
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
          feedbackUntil = performance.now() + 1800;
          say(correction[outcome.cue] ?? current().cue);
        } else if (!tracked.pose?.sideways) say('请侧身，让肩、髋和手腕入镜。');
        else if (now >= feedbackUntil) say(current().cue);
      } else {
        const position = tracked.pose?.sideways ? classifyLift(landmarks, width, height, move) : null;
        if (lift.sample(position, now)) addRep();
        else if (!position) say(framing);
        else if (now >= feedbackUntil) say(lift.stage === 'stand' ? '先侧身站直。' : current().cue);
      }
    } catch {
      if (token === generation) pauseCamera('动作识别中断。请重新开启相机，或点按试玩。');
      return;
    }
  } else if (performance.now() - lastFrameAt > 4000) {
    pauseCamera('相机画面已暂停。请检查相机后重试。');
    return;
  }
  if (token === generation && !finished) timer = setTimeout(() => void sampleFrame(token, lastFrameAt), 48);
}

byId('demo').onclick = () => {
  // A demo always starts from scratch. Return the paused challenge on exit.
  cameraProgress = stage || reps ? {stage, reps, stars} : null;
  stage = reps = stars = 0;
  mode = 'tap';
  say(cameraProgress ? '已保留相机挑战进度。退出试玩后可继续挑战。' : '点按「模拟一次动作」开始。');
  draw();
  byId('manual').focus();
};
byId('manual').onclick = addRep;
byId('camera').onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !ctx) {
    say('此浏览器无法打开相机。请使用 HTTPS 页面，或点按试玩。');
    return;
  }
  const token = ++generation;
  loading = true;
  draw();
  say('请允许访问相机。可随时取消启动。');
  byId('stopCamera').focus();
  try {
    const request = navigator.mediaDevices.getUserMedia({video:{facingMode:'user', width:{ideal:640}, height:{ideal:480}},audio:false});
    // A permission prompt can outlive cancellation, timeout, or a new request.
    const capture = await bounded(request, 20000, 'camera permission timed out').catch(error => {
      void request.then(late => late.getTracks().forEach(track => track.stop()), () => {});
      throw error;
    });
    if (token !== generation) {
      capture.getTracks().forEach(track => track.stop());
      return;
    }
    stream = capture;
    const disconnected = () => {
      if (token === generation) pauseCamera('相机已断开。请检查设备后重新开启。');
    };
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') return disconnected();
    track.addEventListener('ended', disconnected, {once:true});
    video.onerror = disconnected;
    video.srcObject = stream;
    draw();
    say('正在打开相机…');
    await bounded(video.play(), 8000, 'no camera video');
    if (token !== generation) return;
    video.hidden = false;
    if (window.matchMedia('(max-width: 680px)').matches) arena.scrollIntoView({block:'start'});
    say('正在加载动作识别，暂未计数。准备好后会提示你开始。');
    const compatibility = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const poseEngine = await startPoseEngine({compatibility, quality: compatibility ? 'lite' : 'full'});
    if (token !== generation) { poseEngine.close(); return; }
    engine = poseEngine;
    loading = false;
    mode = 'camera';
    resetMotion();
    draw();
    say(framing);
    void sampleFrame(token);
  } catch (error) {
    if (token !== generation) return;
    const message = {
      NotAllowedError: '未获相机权限。请在网站设置中允许相机后重试。',
      NotFoundError: '未检测到相机。可点按试玩。',
      NotReadableError: '相机可能被占用。请关闭其他使用相机的应用。'
    }[error.name];
    pauseCamera(message || (error.name === 'DownloadError' ? '动作识别下载中断。请检查网络后重试。' : error.message === 'camera permission timed out'
      ? '等待授权超时。请检查相机权限后重试。'
      : video.hidden ? '无法打开相机。请重试或点按试玩。' : '无法加载动作识别。请检查网络后重试。'));
  }
};
byId('stopCamera').onclick = () => pauseCamera(loading && !stream ? '已取消启动。'
  : finished ? '相机已关闭。进入下一关后可重新开启。' : '相机已关闭。可重新开启，或从第一关另开试玩。');
byId('next').onclick = () => {
  if (!finished) return;
  if (stage === quests.length - 1) {
    stopCapture();
    complete = true;
    say(mode === 'tap' ? '试玩通关，获得三颗模拟星。' : '相机挑战通关，获得三颗星。');
  } else {
    stage++;
    finished = false;
    reps = 0;
    resetMotion();
    say(mode === 'tap' ? '点按模拟下一关的动作。' : mode === 'camera' ? framing : '点击「继续挑战」重新开启相机。');
  }
  draw();
  if (complete) byId('restart').focus();
  else if (mode === 'tap') byId('manual').focus();
  else if (!mode) byId('camera').focus();
  else {
    byId('stopCamera').focus();
    void sampleFrame(generation);
  }
};
byId('exitDemo').onclick = byId('restart').onclick = () => {
  stopCapture();
  const resume = cameraProgress;
  cameraProgress = null;
  ({stage, reps, stars} = resume || {stage:0, reps:0, stars:0});
  finished = complete = false;
  mode = null;
  resetMotion();
  say(resume ? '已恢复相机挑战进度。点击「继续挑战」重新开启相机。' : introduction);
  draw();
  byId(resume ? 'camera' : 'demo').focus();
};
function suspend() {
  if (loading || stream) pauseCamera('已离开训练画面，相机已关闭。', false);
}
window.addEventListener('pagehide', suspend);
document.addEventListener('visibilitychange', () => { if (document.hidden) suspend(); });
draw();
