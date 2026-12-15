import { CountVoice } from './count-voice.mjs?v=swing2';
import { SwingCoach, referencePace } from './coach.mjs?v=swing2';
import { PoseTracker, restoreLandmarks } from './tracking.mjs';
import { bounded, startPoseEngine } from './vision.mjs';
import { TrainingAudio, cues, guidance, rewards } from './sound.mjs?v=swing2';

const byId = (id) => document.getElementById(id);
const video = byId('feed');
const canvas = byId('overlay');
const ctx = canvas.getContext('2d');
const embeddedWeChat = /MicroMessenger/i.test(navigator.userAgent);
const mobileCamera = embeddedWeChat || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inferenceFrame = document.createElement('canvas');
const inferenceContext = inferenceFrame.getContext('2d', { alpha: false });

function poseFrame(padded, directCanvas) {
  const widthFactor = padded ? 1.20 : 1;
  const heightFactor = padded ? 1.48 : 1;
  const scale = Math.min(1, 640 / Math.max(video.videoWidth * widthFactor, video.videoHeight * heightFactor));
  if (!inferenceContext || (!padded && scale === 1 && !directCanvas)) return { source: video };
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  const frameWidth = Math.round(width * widthFactor);
  const frameHeight = Math.round(height * heightFactor);
  if (inferenceFrame.width !== frameWidth || inferenceFrame.height !== frameHeight) {
    inferenceFrame.width = frameWidth;
    inferenceFrame.height = frameHeight;
  }
  const x = Math.floor((frameWidth - width) / 2);
  const y = Math.round((frameHeight - height) * .22);
  if (padded) {
    inferenceContext.fillStyle = '#30353b';
    inferenceContext.fillRect(0, 0, frameWidth, frameHeight);
  }
  inferenceContext.drawImage(video, x, y, width, height);
  const viewport = padded ? { x: x / frameWidth, y: y / frameHeight, width: width / frameWidth, height: height / frameHeight } : null;
  return { source: inferenceFrame, viewport };
}
const coach = new SwingCoach();
const status = byId('status');
const cadenceReading = byId('cadenceReading');
const celebration = byId('celebration');
let celebrationTimer;
const milestones = {
  first: '第一下，稳稳开场！',
  halfway: '过半啦！',
  steady: '节奏连击',
  goal: '挑战完成！'
};

function celebrate(session, milestone, message = milestones[milestone]) {
  session.celebrated ??= new Set();
  if (session.celebrated.has(milestone)) return;
  session.celebrated.add(milestone);
  clearTimeout(celebrationTimer);
  celebration.hidden = false;
  celebration.dataset.milestone = milestone;
  byId('celebrationText').textContent = message;
  celebrationTimer = setTimeout(() => { celebration.hidden = true; }, 1900);
}
byId('referencePace').textContent = referencePace.target;
const soundStatus = byId('soundStatus');
const mode = byId('sound');
const target = byId('target');
const targetRange = byId('targetRange');
const goalStage = byId('goalStage');
const presetGroups = document.querySelectorAll('.goal-presets');
const music = byId('music');
const sessionMusic = byId('sessionMusic');
const musicPreference = 'kettlebell-music-enabled';
const volume = byId('musicVolume');
const audio = new TrainingAudio((message) => {
  if (mode.value === 'zh' || mode.value === 'en') soundStatus.textContent = message;
});
const countVoice = new CountVoice(audio);
let activeGoal = Number(target.value);
let current = null;
let enginePromise;

function phase(message, kind = '') {
  if (status.textContent !== message) status.textContent = message;
  if (status.dataset.kind !== kind) status.dataset.kind = kind;
}

function renderCount() {
  byId('count').value = coach.count;
  const goalLabel = byId('goalLabel');
  goalLabel.textContent = `/ ${activeGoal}`;
  goalLabel.setAttribute('aria-label', `目标 ${activeGoal} 次`);
  byId('progress').max = activeGoal;
  byId('progress').value = coach.count;
}

function syncMusic() {
  sessionMusic.setAttribute('aria-pressed', String(music.checked));
  volume.disabled = !music.checked;
  fillRange(volume);
  audio.setMusic(Boolean(current?.running && music.checked), Number(volume.value) / 100 * .62);
}

function cueDue(session, key, time) {
  const last = session.spokenCue;
  return time - (last?.at ?? -Infinity) >= (last?.key === key ? 6000 : 1800);
}

function speakCue(session, key, time) {
  if (!cueDue(session, key, time) || !audio.announce([key], mode.value)) return false;
  session.spokenCue = { key, at: time };
  return true;
}

function showOutcome(session, result, sampleTime) {
  if (result.type !== 'rep') session.steadyRun = 0;
  if (result.type === 'limited') {
    const message = '请让肩、髋和摆动的手腕留在画面内。';
    session.feedback = { message, until: sampleTime + 1800 };
    phase(message);
    session.pendingCue = { key: 'limited', until: sampleTime + 1800 };
    return;
  }
  if (result.type === 'angle') {
    const message = '请转到身体侧面。';
    session.feedback = { message, until: sampleTime + 900 };
    phase(message);
    session.pendingCue = { key: 'angle', until: sampleTime + 1200 };
    return;
  }
  if (result.type === 'cue') {
    const [message] = cues[result.cue];
    session.feedback = { message, kind: 'cue', until: sampleTime + 2100 };
    phase(message, 'cue');
    session.pendingCue = { key: result.cue, until: sampleTime + 2100 };
    return;
  }
  renderCount();
  const count = result.count;
  if (session.lastRepTime != null) {
    const gap = sampleTime - session.lastRepTime;
    if (gap > 0 && gap < 4000) session.intervals.push(gap);
  }
  session.lastRepTime = sampleTime;
  if (result.spm) {
    cadenceReading.hidden = false;
    cadenceReading.value = `${result.spm} 次/分钟${result.pace === 'fast' ? ' · 偏快' : result.pace === 'slow' ? ' · 偏慢' : ''}`;
    cadenceReading.dataset.pace = result.pace ?? 'steady';
  }
  const reward = count === 50 ? 'fifty' : count === 100 ? 'hundred' : null;
  const praise = reward ? rewards[reward] : '';
  const spokenReward = mode.value === 'zh' ? reward : null;
  if (count >= activeGoal) {
    countVoice.announce([String(count), spokenReward || 'done'], mode.value, 'goal');
    stop(`目标达成！完成 ${count} 次。${praise}`, { keepFrame: Boolean(session.url), keepVoice: true, kind: 'goal' });
    celebrate(session, 'goal', praise || milestones.goal);
    return;
  }
  if (reward) {
    celebrate(session, reward, `${count} 次 · ${praise}`);
    countVoice.announce([String(count), spokenReward || 'eggSteady'], mode.value, 'milestone');
    session.feedback = { message: praise, kind: 'quiet', until: sampleTime + 1800 };
    phase(praise, 'quiet');
    return;
  }
  session.steadyRun = result.spm && !result.pace ? (session.steadyRun ?? 0) + 1 : 0;
  const milestone = count === 1 ? 'first' : count === Math.ceil(activeGoal / 2) ? 'halfway'
    : session.steadyRun === 3 && !session.celebrated?.has('steady') ? 'steady' : null;
  if (milestone) celebrate(session, milestone);
  if (result.pace && cueDue(session, result.pace, sampleTime)) {
    const [message] = guidance[result.pace];
    // Keep the rep and its pace warning together. Start the cooldown only
    // when the warning actually gets a playback slot.
    countVoice.announce([String(count), result.pace], mode.value, 'count', () => {
      session.spokenCue = { key: result.pace, at: session.sampleTime ?? sampleTime };
    });
    session.feedback = { message, kind: 'cue', until: sampleTime + 2100 };
    phase(message, 'cue');
    return;
  }
  if (session.pendingCue?.until >= sampleTime) {
    countVoice.announce([String(count)], mode.value);
    return;
  }
  const keys = [String(count)];
  if (count === activeGoal - 1) keys.push('final');
  else if (milestone === 'halfway') keys.push('halfway');
  else if (milestone === 'first') keys.push('eggFirst');
  else if (milestone === 'steady') keys.push('eggSteady');
  countVoice.announce(keys, mode.value);
  session.feedback = { message: '已计数。', kind: 'quiet', until: sampleTime + 500 };
  phase('已计数。', 'quiet');
}


const setup = byId('setup');
const training = byId('training');
const stage = byId('stage');
const source = byId('source');
const tracking = byId('tracking');
const facing = byId('facing');
const presets = document.querySelectorAll('[data-goal]');

const messages = {
  body: ['寻找身体', '请侧身站到画面中央，让肩、髋和摆动的手腕入镜。'],
  shoulder: ['未看清肩部', '让一侧肩膀入镜。'],
  hip: ['未看清髋部', '把镜头调低一点，让髋部入镜。'],
  torso: ['未看清躯干', '请侧身露出肩和髋部。'],
  distance: ['距离偏远', '请向镜头靠近一点，让上半身更清楚。'],
  wrist: ['未看清手腕', '让一只手腕的前摆和后摆都入镜。'],
  angle: ['请转身', '请转到身体侧面。'],
  recovering: ['正在恢复追踪', '手腕被挡住了，请保持侧身。'],
  partial: ['局部取景 · 可计数', '肩、髋和手腕已识别。局部取景仍可计数。'],
  ready: ['追踪正常', '保持侧身，可以开始摆动。']
};

function indicator(state, label, tone = 'neutral') {
  if (stage.dataset.state !== state) stage.dataset.state = state;
  if (tracking.value !== label) tracking.value = label;
  byId('trackingBadge').dataset.tone = tone;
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
  if (!(session.feedback?.until >= time)) {
    const needsHelp = embeddedWeChat && reason === 'body' && time - session.reasonSince >= 2800;
    phase(needsHelp ? '请到亮一点的位置，或用系统浏览器打开。' : message, ['ready', 'partial'].includes(reason) ? 'quiet' : '');
  }
}

function playCoaching(session, reason, time) {
  const ready = reason === 'ready' || reason === 'partial';
  if (!ready) {
    session.trackingLostSince ??= time;
    const stableReason = reason !== 'recovering' && time - session.reasonSince >= 850;
    const key = stableReason ? reason : time - session.trackingLostSince >= 1800 ? 'body' : null;
    if (key && speakCue(session, key, time)) session.needsReadyCue = true;
    session.pendingCue = null;
    return;
  }

  session.trackingLostSince = null;
  if (session.pendingCue) {
    const { key, until } = session.pendingCue;
    if (time > until || speakCue(session, key, time)) session.pendingCue = null;
    else return;
  }
  if (session.needsReadyCue && time - session.reasonSince >= 550 && speakCue(session, 'ready', time)) {
    session.needsReadyCue = false;
  }
}

function adaptFraming(session, reason, now) {
  if (!['body', 'shoulder', 'hip', 'torso', 'wrist'].includes(reason)) {
    session.unseenSince = null;
    return;
  }
  session.unseenSince ??= now;
  if (now - session.unseenSince < (session.padded ? 1250 : 500)) return;
  session.padded = !session.padded;
  session.unseenSince = now;
  coach.clearCycle();
}

function drawPose(pose) {
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!pose) return;
  const { points } = pose;
  ctx.strokeStyle = pose.sideways ? '#c5fa46' : '#ffbc76';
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

function showTraining(view) {
  setup.hidden = true;
  training.hidden = false;
  training.dataset.workoutView = view;
  training.scrollTop = 0;
  const finished = view === 'summary';
  byId('review').hidden = !finished;
  byId('summaryActions').hidden = !finished;
  byId('stop').hidden = finished;
  (finished ? byId('back') : byId('stop')).focus({ preventScroll: true });
}

function stop(message, { keepFrame = false, keepVoice = false, kind = '' } = {}) {
  clearTimeout(celebrationTimer);
  celebration.hidden = true;
  const hadSession = Boolean(current);
  if (current) {
    const session = current;
    finishSet(session,kind);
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
  video.playbackRate = 1;
  if (!keepFrame) {
    video.srcObject = null;
    video.removeAttribute('src');
    video.load();
    stage.classList.remove('active');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  source.textContent = keepFrame ? '录像已停止' : '摄像头关闭';
  byId('sourceIcon').dataset.source = keepFrame ? 'video' : 'camera';
  byId('sourceIcon').removeAttribute('title');
  indicator(kind === 'error' ? 'error' : 'idle', kind === 'error' ? '需要重试' : '等待开启', kind === 'error' ? 'warn' : 'neutral');
  cadenceReading.hidden = true;
  if (!keepVoice && !(hadSession && kind === 'error')) {
    countVoice.clear();
    audio.cancelVoice();
  }
  syncMusic();
  coach.clearCycle();
  byId('stop').disabled = true;
  byId('camera').disabled = false;
  byId('file').disabled = false;
  target.disabled = false;
  targetRange.disabled = false;
  goalStage.disabled = false;
  facing.disabled = false;
  phase(message, kind);
  if (hadSession) showTraining('summary');
  if (hadSession && kind === 'error') countVoice.announce(['retry'], mode.value, 'goal');
}

function keepRecordingSampled(session, inferenceMs) {
  if (!session.url) return;
  // Keep the footage moving slowly enough to observe the phases on slower devices.
  const rate = Math.max(.25, Math.min(1, Math.floor(85 / Math.max(inferenceMs, 1) * 4) / 4));
  session.slowRecordingFrames = rate < video.playbackRate ? (session.slowRecordingFrames ?? 0) + 1 : 0;
  if (session.slowRecordingFrames < 2) return;
  video.playbackRate = rate;
  byId('sourceIcon').title = `录像播放 ${rate}×`;
  session.slowRecordingFrames = 0;
}

function getEngine(options) {
  enginePromise ??= startPoseEngine(options).catch((error) => { enginePromise = null; throw error; });
  return enginePromise;
}

async function start(file) {
  if (!target.reportValidity()) return;
  stop('正在准备画面…');
  byId('timer').textContent = '00:00';
  activeGoal = Number(target.value);
  coach.count = 0;
  renderCount();
  target.disabled = true;
  targetRange.disabled = true;
  goalStage.disabled = true;
  facing.disabled = true;
  const directCamera = !file && mobileCamera;
  const session = { intervals: [], tracker: new PoseTracker(), videoCallback: !directCamera && typeof video.requestVideoFrameCallback === 'function' };
  current = session;
  byId('stop').disabled = false;
  byId('camera').disabled = true;
  byId('file').disabled = true;
  source.textContent = file ? '本地录像' : '正在打开摄像头';
  byId('sourceIcon').dataset.source = file ? 'video' : 'camera';
  indicator('starting', '正在启动');
  showTraining('session');

  try {
    if (file) {
      session.url = URL.createObjectURL(file);
      video.src = session.url;
      video.preload = 'auto';
    } else {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('secure-context');
      phase('请允许访问摄像头。');
      const videoConstraints = { facingMode: { ideal: facing.querySelector(':checked').value }, frameRate: { ideal: 30 } };
      if (!directCamera) {
        videoConstraints.width = { ideal: 960 };
        videoConstraints.height = { ideal: 540 };
      }
      const streamRequest = navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      const stream = await bounded(streamRequest, 20000, 'camera-permission-timeout').catch((error) => {
        streamRequest.then((late) => late.getTracks().forEach((track) => track.stop()), () => {});
        throw error;
      });
      if (current !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
      session.stream = stream;
      video.srcObject = stream;
      stream.getVideoTracks().forEach((track) => track.addEventListener('ended', () => {
        if (current === session) stop('摄像头已断开，请重新打开。', { kind: 'error' });
      }, { once: true }));
    }

    video.onerror = () => { if (current === session) stop('无法读取画面。录像请尝试 MP4 或 WebM。', { kind: 'error' }); };
    const engineRequest = getEngine({ compatibility: mobileCamera, quality: mobileCamera ? 'full' : 'lite' });
    void engineRequest.catch(() => {});
    phase('准备中…', 'quiet');
    indicator('loading', '准备中');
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
    session.lastCallback = session.lastResult;
    session.startedAt = session.lastResult;
    session.clock = setInterval(() => {
      if (current === session) byId('timer').textContent = clockText(secondsFor(session));
    }, 500);
    session.watchdog = setInterval(() => {
      if (current !== session) return;
      const now = performance.now();
      const silence = now - session.lastResult;
      if (session.switchingEngine) return;
      if (!session.processing && session.videoCallback && now - session.lastCallback > 1600 && video.readyState >= 2 && video.currentTime !== session.previousTime) {
        video.cancelVideoFrameCallback(session.frame);
        session.videoCallback = false;
        schedule();
        return;
      }
      if (silence > 8500) {
        stop(file ? '录像画面没有更新。请重新选择录像。' : '摄像头画面没有更新。请停止占用摄像头的应用后重试。', { kind: 'error' });
      } else if (silence > 2300) {
        indicator('recovering', '正在恢复追踪', 'warn');
        phase('画面暂时停住了，正在恢复。');
        if (speakCue(session, 'signal', (session.sampleTime ?? 0) + silence)) session.needsReadyCue = true;
      }
    }, 750);
    video.onended = () => { if (current === session) stop(`录像结束。本组 ${coach.count} 次。`, { keepFrame: true, keepVoice: true }); };

    const schedule = () => {
      if (current !== session) return;
      session.frame = session.videoCallback ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
    };
    const frame = async (now, info) => {
      if (current !== session) return;
      session.lastCallback = performance.now();
      const mediaTime = info?.mediaTime ?? video.currentTime;
      // A 34 ms threshold skips alternate frames on a 30 Hz camera.
      const frameDue = directCamera
        ? now - (session.lastSampleAt ?? -Infinity) >= 31
        : mediaTime !== session.previousTime;
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight && frameDue) {
        session.lastSampleAt = now;
        session.previousTime = mediaTime;
        session.processing = true;
        try {
          const inferenceStarted = performance.now();
          const frameInput = poseFrame(session.padded, !engine.background);
          const landmarks = await bounded(Promise.resolve(engine.sample(frameInput.source, now)), 3800, 'Pose frame timed out');
          if (current !== session) return;
          session.lastResult = performance.now();
          keepRecordingSampled(session, session.lastResult - inferenceStarted);
          if (session.stream && engine.background && !session.recovered) {
            if (landmarks?.length) session.emptyFramesSince = null;
            else {
              session.emptyFramesSince ??= performance.now();
              if (performance.now() - session.emptyFramesSince >= 2600) {
                throw new Error('Pose worker returned no landmarks while camera frames were arriving');
              }
            }
          }
          // On phones the live video clock can stall while decoded frames keep arriving.
          const sampleTime = directCamera ? now - session.startedAt : mediaTime * 1000;
          session.sampleTime = sampleTime;
          const result = session.tracker.sample(restoreLandmarks(landmarks, frameInput.viewport), video.videoWidth, video.videoHeight, sampleTime);
          drawPose(result.pose);
          describeTracking(session, result.reason, sampleTime);
          const outcome = coach.update(result.incomplete ? null : result.pose, sampleTime);
          if (outcome) showOutcome(session, outcome, sampleTime);
          else if (session.feedback?.until >= sampleTime) phase(session.feedback.message, session.feedback.kind);
          if (current !== session) return;
          if (coach.lastRepAt === null || sampleTime - (session.lastRepTime ?? -Infinity) > 2800) cadenceReading.hidden = true;
          playCoaching(session, result.reason, sampleTime);
          adaptFraming(session, result.reason, sampleTime);
        } catch (error) {
          if (current !== session) return;
          console.warn(error);
          engine.close();
          enginePromise = null;
          if (session.recovered) {
            stop('计数中断，请重新打开画面。', { kind: 'error' });
            return;
          }
          session.recovered = true;
          session.switchingEngine = true;
          indicator('recovering', '正在恢复', 'warn');
          phase('正在恢复，次数已保留。');
          try {
            engine = await getEngine({ compatibility: true });
            if (current !== session) return;
            stage.dataset.engine = 'compatibility';
            stage.dataset.model = engine.quality;
            coach.clearCycle();
            session.tracker = new PoseTracker();
            session.lastCallback = performance.now();
            session.lastResult = session.lastCallback;
            session.switchingEngine = false;
          } catch {
            if (current === session) stop('无法继续计数，请重新打开画面。', { kind: 'error' });
            return;
          }
        } finally {
          session.processing = false;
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
    const cause = error.message === 'camera-permission-timeout' ? '等待摄像头授权超时。请检查浏览器的摄像头权限后重试。'
      : error.message === 'secure-context' ? '摄像头需要通过 HTTPS 或 localhost 打开。'
      : failures[error.name] ?? (stage.classList.contains('active') ? '无法开始计数，请刷新后重试。' : '无法启动训练，请检查摄像头或录像格式后重试。');
    stop(cause, { kind: 'error' });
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
byId('back').onclick = () => {
  stop('设定目标后，打开摄像头或选择录像。');
  training.hidden = true;
  setup.hidden = false;
  byId('camera').focus({ preventScroll: true });
};
for (const [id, shift] of [['decrease', -1], ['increase', 1]]) {
  byId(id).onclick = () => {
    const value = Number.isInteger(target.valueAsNumber) ? target.valueAsNumber : activeGoal;
    target.value = Math.max(Number(target.min), Math.min(Number(target.max), value + shift));
    target.dispatchEvent(new Event('input'));
  };
}
byId('reset').onclick = () => {
  coach.count = 0;
  coach.clearCycle();
  if (current) {
    current.feedback = null;
    current.pendingCue = null;
    current.celebrated?.clear();
    current.steadyRun = 0;
    current.intervals = [];
    current.lastRepTime = null;
    current.spokenCue = null;
  }
  clearTimeout(celebrationTimer);
  celebration.hidden = true;
  renderCount();
  countVoice.clear();
  audio.cancelVoice();
  if (!current) {
    phase('已归零。');
    displayResult({count:0,target:activeGoal,seconds:0},'');
  }
};
for (const button of presets) {
  button.onclick = () => {
    target.value = button.dataset.goal;
    target.oninput();
  };
}
target.oninput = () => {
  for (const button of presets) button.setAttribute('aria-pressed', String(button.dataset.goal === target.value));
  if (!target.validity.valid) { target.setAttribute('aria-invalid','true'); return; }
  target.removeAttribute('aria-invalid');
  activeGoal = target.valueAsNumber;
  targetRange.value = target.value;
  fillRange(targetRange);
  coach.count = 0;
  renderCount();
};
goalStage.onchange = () => {
  const selected = goalStage.querySelector(':checked').value;
  for (const group of presetGroups) {
    group.hidden = group.dataset.stage !== selected;
    if (group.hidden) continue;
    const levels = group.querySelectorAll('[data-goal]');
    const min = levels[0].dataset.goal;
    const max = levels[levels.length - 1].dataset.goal;
    target.min = targetRange.min = byId('targetMin').textContent = min;
    target.max = targetRange.max = byId('targetMax').textContent = max;
  }
  if (!target.validity.valid) target.value = target.min;
  target.oninput();
};
targetRange.oninput = () => {
  target.value = targetRange.value;
  target.oninput();
};
mode.onchange = () => {
  countVoice.clear();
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
    const played = audio.preview(language);
    soundStatus.textContent = played ? '正在试听教练语音。' :
      language === 'beep' ? '正在试听提示音。' : '教练语音暂不可用，已启用提示音。';
  } finally {
    button.disabled = mode.value === 'off';
  }
};
try {
  const savedMusic = localStorage.getItem(musicPreference);
  if (savedMusic !== null) music.checked = savedMusic === 'true';
} catch {
  // Training still works when storage is unavailable.
}
music.onchange = () => {
  try {
    localStorage.setItem(musicPreference, String(music.checked));
  } catch {
    // The current workout does not depend on storage.
  }
  syncMusic();
};
sessionMusic.onclick = () => {
  music.checked = !music.checked;
  music.onchange();
};
syncMusic();
volume.oninput = syncMusic;
window.addEventListener('pagehide', () => stop('已停止。'));

function fillRange(input) {
  const pct = (input.valueAsNumber - Number(input.min)) / (Number(input.max)-Number(input.min));
  input.style.setProperty('--fill', (100*pct)+'%');
}
fillRange(targetRange);

const historyKey = 'swing-sessions-v1';
const historyDialog = byId('log');
let previousFile = false;
let sessions = [];
let stored = true;
try {
  const saved = JSON.parse(localStorage.getItem(historyKey) || '[]');
  if (Array.isArray(saved)) sessions = saved.filter(item =>
    item && Number.isInteger(item.count) && item.count > 0 && Number.isFinite(item.seconds) &&
    Number.isInteger(item.target) && Number.isFinite(item.at)).slice(0,30);
} catch { stored = false; }

function secondsFor(session) {
  if (!session.running) return 0;
  const value = session.url ? video.currentTime : (performance.now()-session.startedAt)/1000;
  return Number.isFinite(value) ? Math.max(0,value) : 0;
}

function clockText(seconds) {
  const s = Math.floor(seconds);
  return [Math.floor(s/60),s%60].map(n=>String(n).padStart(2,'0')).join(':');
}

function saveSessions() {
  try {
    if (sessions.length) localStorage.setItem(historyKey,JSON.stringify(sessions));
    else localStorage.removeItem(historyKey);
    stored = true;
  } catch { stored = false; }
}

function displayResult(item,kind) {
  const {count, target:goal, seconds} = item;
  const percent = Math.min(100,Math.floor(count*100/goal));
  byId('resultTitle').textContent = kind==='error' ? '训练中断' : kind==='goal' ? '目标达成' : '本组小结';
  byId('totalReps').textContent = count;
  byId('resultGoal').textContent = '目标 '+goal+' 次';
  byId('arc').style.strokeDasharray = percent+' 100';
  byId('arc').style.strokeLinecap = percent ? 'round' : 'butt';
  byId('percent').textContent = percent+'%';
  byId('elapsed').textContent = clockText(seconds);
  byId('average').textContent = item.average || '—';
  byId('average').setAttribute('aria-label',item.average ? item.average+' 次/分钟' : '暂无节奏数据');
  const values = item.paces || [];
  byId('trend').hidden = values.length < 3;
  if (values.length >= 3) {
    const low = Math.min(...values), high = Math.max(...values);
    const range = Math.max(12,high-low);
    byId('extent').textContent = (low === high ? low : low+'–'+high) + ' 次/分钟';
    byId('trace').setAttribute('points', values.map((pace,i) => {
      const y = 26 - 44 * (pace-(low+high)/2) / range;
      return (2 + i*316/(values.length-1))+','+y;
    }).join(' '));
  }
  byId('again').textContent = previousFile ? '选择下一段录像' : kind==='error' ? '重新尝试' : '再练一组';
}

function finishSet(session,kind) {
  clearInterval(session.clock);
  previousFile = Boolean(session.url);
  const item = {at:Date.now(),count:coach.count,target:activeGoal,seconds:secondsFor(session),file:previousFile};
  // Use time between valid reps. Exclude setup time and breaks of four seconds or more.
  const times = session.intervals;
  if (times.length) {
    const meanPace = gaps => Math.round(60000*gaps.length / gaps.reduce((sum,gap)=>sum+gap,0));
    item.average = meanPace(times);
    const stride = Math.ceil(times.length/40);
    item.paces = [];
    for(let i=0;i<times.length;i+=stride) item.paces.push(meanPace(times.slice(i,i+stride)));
  }
  displayResult(item,kind);
  if (session.running && item.count > 0) {
    sessions = [item,...sessions].slice(0,30);
    saveSessions();
  }
}

byId('again').onclick = () => byId(previousFile ? 'file' : 'camera').click();
function listSessions() {
  const list = byId('sessions');
  list.replaceChildren();
  byId('storageHint').textContent = stored ? '仅在本机保留最近 30 组，不保存视频。' : '浏览器存储不可用，记录可能无法保存。';
  byId('clearLog').hidden = !sessions.length;
  byId('clearConfirm').hidden = true;
  if (!sessions.length) list.textContent = '暂时没有记录。完成第一组后，在这里查看成绩。';
  for (const item of sessions) {
    const row = document.createElement('article');
    const when = document.createElement('div');
    const info = document.createElement('small');
    const score = document.createElement('strong');
    when.textContent = new Date(item.at).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    info.textContent = [item.file?'录像':'实时',clockText(item.seconds),item.average?item.average+' 次/分钟':'—'].join(' · ');
    score.textContent = item.count+' / '+item.target;
    when.append(info);
    row.append(when,score);
    list.append(row);
  }
}
byId('history').onclick = () => { listSessions(); historyDialog.showModal(); };
byId('closeLog').onclick = () => historyDialog.close();
byId('clearLog').onclick = () => {
  byId('clearLog').hidden = true;
  byId('clearConfirm').hidden = false;
  byId('cancelClear').focus();
};
byId('cancelClear').onclick = () => { listSessions(); byId('clearLog').focus(); };
byId('confirmClear').onclick = () => { sessions=[]; saveSessions(); listSessions(); byId('closeLog').focus(); };
