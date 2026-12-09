import { SwingCoach } from './coach.mjs';
import { PoseTracker } from './tracking.mjs';
import { bounded, startPoseEngine } from './vision.mjs';
import { TrainingAudio, cues } from './sound.mjs';

const byId = (id) => document.getElementById(id);
const video = byId('feed');
const canvas = byId('overlay');
const ctx = canvas.getContext('2d');
const inferenceFrame = document.createElement('canvas');
const inferenceContext = inferenceFrame.getContext('2d', { alpha: false });

function poseFrame() {
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  if (scale === 1 || !inferenceContext) return video;
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  if (inferenceFrame.width !== width || inferenceFrame.height !== height) {
    inferenceFrame.width = width;
    inferenceFrame.height = height;
  }
  inferenceContext.drawImage(video, 0, 0, width, height);
  return inferenceFrame;
}
const coach = new SwingCoach();
const status = byId('status');
const soundStatus = byId('soundStatus');
const mode = byId('sound');
const target = byId('target');
const music = byId('music');
const volume = byId('musicVolume');
const audio = new TrainingAudio((message) => {
  if (mode.value === 'zh' || mode.value === 'en') soundStatus.textContent = message;
});
let activeGoal = Number(target.value);
let current = null;
let enginePromise;

function phase(message, kind = '') {
  if (status.textContent !== message) status.textContent = message;
  if (status.dataset.kind !== kind) status.dataset.kind = kind;
}

function renderCount() {
  byId('count').value = coach.count;
  byId('goalLabel').textContent = `/ ${activeGoal} 次`;
  byId('progress').max = activeGoal;
  byId('progress').value = coach.count;
}

function syncMusic() {
  audio.setMusic(Boolean(current?.running && music.checked), Number(volume.value) / 100 * .62);
}

function showOutcome(session, result, sampleTime) {
  if (result.type === 'angle') {
    const message = '请转到身体侧面。';
    session.feedback = { message, until: sampleTime + 900 };
    phase(message);
    return;
  }
  if (result.type === 'cue') {
    const [message] = cues[result.cue];
    session.feedback = { message, kind: 'cue', until: sampleTime + 2100 };
    phase(message, 'cue');
    if (sampleTime - (session.lastCueAt ?? -Infinity) >= 2600) {
      audio.announce([result.cue], mode.value);
      session.lastCueAt = sampleTime;
    }
    return;
  }
  renderCount();
  const count = result.count;
  if (count >= activeGoal) {
    audio.announce([String(count), 'done'], mode.value, true);
    stop(`目标达成！完成 ${count} 次。`, { keepFrame: Boolean(session.url), keepVoice: true, kind: 'goal' });
    return;
  }
  const keys = [String(count)];
  if (count === activeGoal - 1) keys.push('final');
  else if (activeGoal >= 6 && count === Math.ceil(activeGoal / 2)) keys.push('halfway');
  audio.announce(keys, mode.value, true);
  session.feedback = { message: '已计数。', until: sampleTime + 500 };
  phase('已计数。');
}


const stage = byId('stage');
const source = byId('source');
const tracking = byId('tracking');
const facing = byId('facing');

const messages = {
  body: ['寻找身体', '请站到画面中央，侧身露出肩、髋和双手。'],
  torso: ['躯干被遮挡', '请移动镜头，露出肩部和髋部。'],
  distance: ['距离偏远', '请向镜头靠近一点，让上半身更清楚。'],
  wrist: ['手腕被遮挡', '请让双手和前摆区域留在画面里。'],
  angle: ['请转身', '请转到身体侧面。'],
  recovering: ['正在恢复追踪', '手腕短暂被遮挡，保持侧身，网页会自动恢复。'],
  partial: ['追踪中 · 下肢少量遮挡', '已识别肩、髋和双手。能拍到膝盖时，动作反馈会更完整。'],
  ready: ['追踪正常', '保持侧身，可以开始摆动。']
};

function indicator(state, label, tone = 'neutral') {
  if (stage.dataset.state !== state) stage.dataset.state = state;
  if (tracking.value !== label) tracking.value = label;
  tracking.dataset.tone = tone;
}

function describeTracking(session, reason, time) {
  if (session.reason !== reason) {
    session.reason = reason;
    session.reasonSince = time;
  }
  const stable = reason === 'ready' || reason === 'partial' || time - session.reasonSince >= 350;
  if (!stable) return;
  const [label, message] = messages[reason];
  indicator(reason === 'partial' ? 'ready' : reason, label, ['ready', 'partial'].includes(reason) ? 'ready' : 'warn');
  if (!(session.feedback?.until >= time)) phase(message);
}

function drawPose(pose) {
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!pose) return;
  const { points } = pose;
  ctx.strokeStyle = pose.sideways ? '#88f0cf' : '#f8c591';
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = Math.max(2, canvas.height / 220);
  ctx.lineCap = 'round';
  const shown = (p) => p && (p.visibility ?? 1) >= .25;
  for (const [from, to] of [[0,1],[1,2],[0,3],[3,4],[4,5]]) {
    if (!shown(points[from]) || !shown(points[to])) continue;
    ctx.beginPath();
    ctx.moveTo(points[from].x, points[from].y);
    ctx.lineTo(points[to].x, points[to].y);
    ctx.stroke();
  }
  for (const p of points) {
    if (!shown(p)) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ctx.lineWidth * 1.45, 0, Math.PI * 2);
    ctx.fill();
  }
}

function stop(message, { keepFrame = false, keepVoice = false, kind = '' } = {}) {
  if (current) {
    const session = current;
    current = null;
    clearInterval(session.watchdog);
    if (session.frame !== undefined) {
      if (session.videoCallback) video.cancelVideoFrameCallback(session.frame);
      else cancelAnimationFrame(session.frame);
    }
    video.onerror = null;
    video.onended = null;
    session.stream?.getTracks().forEach((track) => track.stop());
    video.pause();
    if (session.url) URL.revokeObjectURL(session.url);
  }
  if (!keepFrame) {
    video.srcObject = null;
    video.removeAttribute('src');
    video.load();
    stage.classList.remove('active');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  source.textContent = keepFrame ? '录像已停止' : '摄像头关闭';
  indicator(kind === 'error' ? 'error' : 'idle', kind === 'error' ? '需要重试' : '等待开启', kind === 'error' ? 'warn' : 'neutral');
  if (!keepVoice) audio.cancelVoice();
  syncMusic();
  coach.clearCycle();
  byId('stop').disabled = true;
  byId('camera').disabled = false;
  byId('file').disabled = false;
  target.disabled = false;
  facing.disabled = false;
  phase(message, kind);
}

function getEngine() {
  enginePromise ??= startPoseEngine().catch((error) => { enginePromise = null; throw error; });
  return enginePromise;
}

async function start(file) {
  if (!target.reportValidity()) return;
  stop('正在准备画面…');
  activeGoal = Number(target.value);
  coach.count = 0;
  renderCount();
  target.disabled = true;
  facing.disabled = true;
  const session = { tracker: new PoseTracker(), videoCallback: typeof video.requestVideoFrameCallback === 'function' };
  current = session;
  byId('stop').disabled = false;
  byId('camera').disabled = true;
  byId('file').disabled = true;
  source.textContent = file ? '本地录像' : '正在打开摄像头';
  indicator('starting', '正在启动');

  try {
    if (file) {
      session.url = URL.createObjectURL(file);
      video.src = session.url;
      video.preload = 'auto';
    } else {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('secure-context');
      phase('等待摄像头授权。请查看浏览器的权限提示。');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing.value }, width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 30 } }, audio: false });
      if (current !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
      session.stream = stream;
      video.srcObject = stream;
      stream.getVideoTracks().forEach((track) => track.addEventListener('ended', () => {
        if (current === session) stop('摄像头已断开。重新打开摄像头即可重试。', { kind: 'error' });
      }, { once: true }));
    }

    video.onerror = () => { if (current === session) stop('无法读取画面。录像请尝试 MP4 或 WebM。', { kind: 'error' }); };
    const engineRequest = getEngine();
    void engineRequest.catch(() => {});
    phase('正在加载姿态模型…');
    indicator('loading', '正在加载识别');
    if (!file) {
      await bounded(video.play(), 10000, 'Camera returned no playable frames');
      if (current !== session) return;
      stage.classList.add('active');
      source.textContent = '实时摄像头';
    }
    let engine = await engineRequest;
    if (current !== session) return;
    stage.dataset.engine = engine.background ? 'worker' : 'compatibility';
    stage.dataset.model = engine.quality;
    if (file) await bounded(video.play(), 10000, 'Recording returned no playable frames');
    if (current !== session) return;
    stage.classList.add('active');
    session.running = true;
    syncMusic();
    phase('正在寻找身体位置。');
    indicator('body', '寻找身体');
    session.lastResult = performance.now();
    session.watchdog = setInterval(() => {
      if (current !== session) return;
      const silence = performance.now() - session.lastResult;
      if (silence > 8500) {
        stop(file ? '录像画面没有更新。请重新选择录像。' : '摄像头画面没有更新。请停止占用摄像头的应用后重试。', { kind: 'error' });
      } else if (silence > 2300) {
        indicator('recovering', '正在恢复追踪', 'warn');
        phase('画面暂未更新，正在重新连接识别。');
      }
    }, 750);
    video.onended = () => { if (current === session) stop(`录像结束。本组 ${coach.count} 次。`, { keepFrame: true, keepVoice: true }); };

    const schedule = () => {
      if (current !== session) return;
      session.frame = session.videoCallback ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
    };
    const frame = async (now, info) => {
      if (current !== session) return;
      const mediaTime = info?.mediaTime ?? video.currentTime;
      if (video.readyState >= 2 && mediaTime !== session.previousTime) {
        session.previousTime = mediaTime;
        try {
          const landmarks = await bounded(Promise.resolve(engine.sample(poseFrame(), now)), 3800, 'Pose frame timed out');
          if (current !== session) return;
          session.lastResult = performance.now();
          const sampleTime = mediaTime * 1000;
          const result = session.tracker.sample(landmarks, video.videoWidth, video.videoHeight, sampleTime);
          drawPose(result.pose);
          describeTracking(session, result.reason, sampleTime);
          const outcome = coach.update(result.incomplete ? null : result.pose, sampleTime);
          if (outcome) showOutcome(session, outcome, sampleTime);
          else if (session.feedback?.until >= sampleTime) phase(session.feedback.message, session.feedback.kind);
        } catch (error) {
          if (current !== session) return;
          console.warn(error);
          engine.close();
          enginePromise = null;
          if (session.recovered) {
            stop('姿态识别中断。请重新打开画面。', { kind: 'error' });
            return;
          }
          session.recovered = true;
          phase('正在重新启动姿态识别…');
          try {
            engine = await getEngine();
          } catch {
            if (current === session) stop('姿态识别无法恢复，请重新打开画面。', { kind: 'error' });
            return;
          }
        }
      }
      schedule();
    };
    schedule();
  } catch (error) {
    if (current !== session) return;
    console.error(error);
    const failures = {
      NotAllowedError: '摄像头权限未开启。请允许这个网站访问摄像头后重试。',
      NotFoundError: '没有检测到摄像头。你也可以选择本地录像。',
      NotReadableError: '无法打开摄像头，请检查是否被其他应用占用。',
      NotSupportedError: '无法播放这段录像。请尝试 MP4 或 WebM。'
    };
    stop(error.message === 'secure-context' ? '摄像头需要通过 HTTPS 或 localhost 打开。' : (failures[error.name] ?? (file ? '录像或姿态模型无法加载，请检查网络和视频格式后重试。' : '摄像头或姿态模型无法加载，请检查网络和设备后重试。')), { kind: 'error' });
  }
}

byId('camera').onclick = () => { audio.unlock(mode.value); void start(); };
byId('file').onclick = () => {
  if (!target.reportValidity()) return;
  audio.unlock(mode.value);
  byId('videoFile').click();
};
byId('videoFile').onchange = (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (file) void start(file);
};
byId('stop').onclick = () => stop('已停止，保留本组次数。');
byId('reset').onclick = () => {
  coach.count = 0;
  coach.clearCycle();
  if (current) current.feedback = null;
  renderCount();
  audio.cancelVoice();
  if (!current) phase('已归零。打开摄像头或选择录像。');
};
target.oninput = () => {
  if (!target.validity.valid) return;
  activeGoal = Number(target.value);
  coach.count = 0;
  renderCount();
};
mode.onchange = () => {
  audio.cancelVoice();
  soundStatus.textContent = '';
  audio.unlock(mode.value);
  byId('testSound').disabled = mode.value === 'off';
};
byId('testSound').onclick = async () => {
  const language = mode.value;
  const session = current;
  const button = byId('testSound');
  button.disabled = true;
  soundStatus.textContent = '正在准备试听…';
  try {
    await audio.unlock(language);
    if (language !== mode.value || session !== current) return;
    const played = audio.announce(['3'], language, true);
    soundStatus.textContent = played ? '正在试听教练语音。' :
      language === 'beep' ? '正在试听提示音。' : '教练语音暂不可用，已启用提示音。';
  } finally {
    button.disabled = mode.value === 'off';
  }
};
music.onchange = syncMusic;
volume.oninput = syncMusic;
window.addEventListener('pagehide', () => stop('已停止。'));

