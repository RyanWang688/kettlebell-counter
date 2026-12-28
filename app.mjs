import { CountVoice } from './count-voice.mjs?v=phrase1';
import { SwingCoach, referencePace } from './coach.mjs?v=apex1';
import { RecordingSampler, PoseTracker, restoreLandmarks } from './tracking.mjs?v=route1';
import { bounded, startPoseEngine } from './vision.mjs';
import { cloud } from './cloud.mjs';
import { Account, validConfig } from './account.mjs';
import { add, clear, merge, pending, signedOut, valid, visible } from './records.mjs';
import { TrainingAudio, allowHalfway, cues, guidance, rewards } from './sound.mjs?v=voice1';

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
  if (milestone === 'goal') byId('resultTitle').before(celebration);
  celebration.hidden = false;
  celebration.dataset.milestone = milestone;
  byId('celebrationText').textContent = message;
  if (milestone === 'goal') return;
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
const musicTrack = byId('musicTrack');
const trackPreference = 'kettlebell-music-track';
let musicPreview = null;
const practice = byId('practice');
const reader = byId('reader');
const retryAudio = byId('retryAudio');
let outputPaused = false;
let packWarning = '';
function updateAudioNotice() {
  const message = outputPaused ? '声音已暂停。' : packWarning;
  soundStatus.textContent = message;
  retryAudio.hidden = !message;
  retryAudio.textContent = message ? message + ' 点按重试' : '';
}
const audio = new TrainingAudio((message, language) => {
  if (mode.value !== language) return;
  packWarning = message;
  updateAudioNotice();
});
retryAudio.onclick = async () => {
  retryAudio.disabled = true;
  try {
    await audio.unlock(mode.value);
    if (audio.context?.state === 'running' && !audio.packs.get(mode.value)?.failed) {
      outputPaused = false;
      packWarning = '';
      updateAudioNotice();
      syncMusic();
    }
  } finally { retryAudio.disabled = false; }
};
const countVoice = new CountVoice(audio);
let activeGoal = Number(target.value);
let current = null;
let enginePromise;

function needsAudio() {
  return !document.hidden && (current || countVoice.pending) &&
    (mode.value !== 'off' || music.checked);
}
function recoverOutput() {
  if (!needsAudio() || !audio.context) return;
  if (audio.context.state === 'running') {
    countVoice.flush();
    return;
  }
  outputPaused = true;
  updateAudioNotice();
  void audio.resume();
}
audio.onOutputState = state => {
  if (state !== 'running') {
    recoverOutput();
  } else {
    if (outputPaused) {
      outputPaused = false;
      updateAudioNotice();
    }
    syncMusic();
  }
};
// Follow the OS-selected output. Some browsers emit only a device change,
// others only the AudioContext state event. Neither requires microphone access.
navigator.mediaDevices?.addEventListener?.('devicechange', recoverOutput);
document.addEventListener('visibilitychange', recoverOutput);

function phase(message, kind = '') {
  if (status.textContent !== message) status.textContent = message;
  if (status.dataset.kind !== kind) status.dataset.kind = kind;
}

function renderCount(shown = coach.count) {
  byId('count').value = shown;
  const goalLabel = byId('goalLabel');
  goalLabel.textContent = `/ ${activeGoal}`;
  goalLabel.setAttribute('aria-label', `目标 ${activeGoal} 次`);
  byId('progress').max = activeGoal;
  byId('progress').value = shown;
}

// Camera frames arrive after the moment they show. Browsers that do not
// report a capture time get a typical phone delay.
const captureDelay = 40;

// Speak and show a rep as the hands reach the top. The coach confirms it on
// the way down. A rejected swing gives its number back to the next one.
function followForecast(session, forecast, sampleTime, frameTime) {
  if (forecast === session.forecast) return;
  if (session.forecast) withdrawForecast(session);
  if (!forecast) return;
  session.forecast = forecast;
  const wallTime = frameTime + (forecast.at - sampleTime) / (session.url ? video.playbackRate : 1);
  countVoice.anticipate(String(forecast.count), mode.value, wallTime);
  // A screen reader announces confirmed counts only.
  if (reader.checked) return;
  session.showAt = setTimeout(() => {
    if (current === session && session.forecast === forecast) renderCount(forecast.count);
  }, Math.max(0, wallTime - performance.now() - 16));
}

function withdrawForecast(session) {
  clearTimeout(session.showAt);
  if (!session.forecast) return;
  session.forecast = null;
  countVoice.retract();
  renderCount();
}

function syncMusic() {
  const sound = reader.checked ? '读屏报数' : mode.selectedOptions[0].textContent;
  byId('audioSettings').textContent = sound + ' · 音乐' + (music.checked && volume.valueAsNumber ? '开' : '关') + '  ›';
  byId('testSound').disabled = mode.value === 'off';
  sessionMusic.setAttribute('aria-pressed', String(music.checked));
  volume.disabled = musicTrack.disabled = !music.checked;
  fillRange(volume);
  const training = current?.running && !current.suspended && (current.url || current.readyAt != null);
  audio.setMusic(Boolean((training || musicPreview) && music.checked), Number(volume.value) / 100 * .62);
}

function cueDue(session, key, time) {
  const last = session.spokenCue;
  return time - (last?.at ?? -Infinity) >= (last?.key === key ? 6000 : 1800);
}

function speakCue(session, key, time) {
  // Advice is never cut short, so a count that is already waiting goes first.
  if (countVoice.pending || countVoice.reward || !cueDue(session, key, time) || !audio.announce([key], mode.value)) return false;
  session.spokenCue = { key, at: time };
  return true;
}

function showOutcome(session, result, sampleTime) {
  if (result.type !== 'rep') session.steadyRun = 0;
  if (result.type === 'limited') {
    const message = session.url ? '录像中肩、髋或手腕不完整。' : '请让肩、髋和摆动的手腕留在画面内。';
    session.feedback = { message, until: sampleTime + 1800 };
    phase(message);
    session.pendingCue = session.url ? null : { key: 'limited', until: sampleTime + 1800 };
    return;
  }
  if (result.type === 'angle') {
    const message = session.url ? '录像为正面视角，请改用侧面录像。' : '请转到身体侧面。';
    session.feedback = { message, until: sampleTime + 900 };
    phase(message);
    session.pendingCue = session.url ? null : { key: 'angle', until: sampleTime + 1200 };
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
  session.needsReadyCue = false;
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
    if (session.url && session.sampler.incomplete(sampleTime)) {
      session.incompleteRecording = true;
      stop('录像分析不完整。请改善照明并保持肩、髋和手腕入镜。');
      return;
    }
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
  // Leave space for the first cue and the 50/100 rewards on adjacent reps.
  else if (milestone === 'halfway' && allowHalfway(activeGoal, count)) keys.push('halfway');
  else if (milestone === 'first') keys.push('eggFirst');
  else if (milestone === 'steady') keys.push('eggSteady');
  countVoice.announce(keys, mode.value, keys[1] === 'halfway' ? 'milestone' : 'count');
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
    const stablePose = reason === 'ready' || reason === 'partial';
    const text = session.url
      ? reason === 'angle' ? '录像为正面视角，请改用侧面录像。'
      : reason === 'partial' ? '录像分析中 · 局部取景仍可计数。'
      : stablePose ? '正在分析录像' : '录像分析中 · ' + label
      : stablePose && coach.count ? '训练中 · ' + label
      : needsHelp ? '请到亮一点的位置，或用系统浏览器打开。' : message;
    phase(text, stablePose ? 'quiet' : '');
  }
}

function playCoaching(session, reason, time) {
  const ready = reason === 'ready' || reason === 'partial';
  // Recorded posture cannot be adjusted live. Keep technique feedback and counts.
  if (session.url && !ready) { session.pendingCue = null; return; }
  if (!ready) {
    session.readySince = null;
    session.trackingLostSince ??= time;
    const stableReason = reason !== 'recovering' && time - session.reasonSince >= 850;
    const key = stableReason ? reason : time - session.trackingLostSince >= 1800 ? 'body' : null;
    if (key && speakCue(session, key, time)) session.needsReadyCue = true;
    session.pendingCue = null;
    return;
  }

  session.trackingLostSince = null;
  if (!session.url && session.readyAt == null) {
    session.readySince ??= time;
    if (time - session.readySince >= 350 || coach.count > 0) {
      session.readyAt = performance.now();
      session.needsReadyCue = !coach.count;
      syncMusic();
    }
  }
  if (session.pendingCue) {
    const { key, until } = session.pendingCue;
    if (time > until || speakCue(session, key, time)) session.pendingCue = null;
    else return;
  }
  if (!session.url && session.needsReadyCue && session.readyAt != null && time - session.reasonSince >= 350 && speakCue(session, 'ready', time)) {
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
  if (!finished) {
    training.append(celebration, retryAudio);
    if (audio.context?.state !== 'running') recoverOutput();
    previewId++;
    soundStatus.textContent = '';
    byId('saveNotice').textContent = '';
    status.setAttribute('aria-live', reader.checked || mode.value !== 'off' ? 'off' : 'polite');
  } else {
    status.setAttribute('aria-live', 'polite');
    byId('summaryActions').prepend(retryAudio);
  }
  (finished ? byId('resultTitle') : byId('stop')).focus({ preventScroll: true });
}

function stop(message, { keepFrame = false, keepVoice = false, kind = '' } = {}) {
  clearTimeout(celebrationTimer);
  celebration.hidden = true;
  const hadSession = Boolean(current);
  if (current) {
    const session = current;
    withdrawForecast(session);
    releaseWakeLock(session);
    // End-of-file, manual stop and early goal must all validate coverage.
    if (session.url && session.running) {
      session.incompleteRecording ??= session.sampler.incomplete(kind === 'goal'
        ? session.sampleTime : video.currentTime * 1000);
      if (session.incompleteRecording && !kind && !session.ended) {
        message = '录像分析不完整。请改善照明并保持肩、髋和手腕入镜。';
      }
    }
    message += timingReport(session);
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
  target.disabled = false;
  targetRange.disabled = false;
  goalStage.disabled = false;
  facing.disabled = false;
  phase(message, kind);
  if (hadSession) {
    if (!countVoice.pending) retryAudio.hidden = true;
    showTraining('summary');
  }
  if (hadSession && kind === 'error') countVoice.announce(['retry'], mode.value, 'goal');
}

// Slow down sustained load in RecordingSampler. For an isolated worker
// stall, hold the decoder before it skips an entire swing apex.
async function inferFrame(session, engine, source, now) {
  let held = false;
  const hold = session.url && setTimeout(() => {
    if (current !== session || session.suspended || video.paused || video.ended) return;
    video.pause();
    held = true;
  }, 110 / video.playbackRate);
  try {
    const result = await bounded(Promise.resolve(engine.sample(source, now)), 3800, 'Pose frame timed out');
    if (held && current === session && video.paused && !session.suspended) await playRecording(session);
    return result;
  } finally {
    clearTimeout(hold);
  }
}

async function playRecording(session) {
  if (session.suspended || video.ended) return;
  const attempt = session.playAttempt = Symbol();
  try {
    await bounded(video.play(), 10000, 'Recording returned no playable frames');
  } catch (error) {
    if (current === session && !session.suspended && session.playAttempt === attempt) throw error;
  }
}

// Keep the screen on while the phone stands out of reach. Optional: the
// workout also runs where the browser has no wake lock or refuses it.
async function keepAwake(session) {
  try {
    const lock = await navigator.wakeLock?.request('screen');
    if (current !== session || session.suspended) void lock?.release();
    else session.wakeLock = lock;
  } catch {}
}

function releaseWakeLock(session) {
  void session.wakeLock?.release().catch(() => {});
  session.wakeLock = null;
}

function pauseCamera(session) {
  // Leaving again while the camera reopens extends the same pause.
  if (!session.suspended) session.pausedAt = performance.now();
  session.suspended = true;
  session.resuming = null;
  withdrawForecast(session);
  releaseWakeLock(session);
  session.stream?.getTracks().forEach(track => track.stop());
  session.stream = null;
  video.srcObject = null;
  countVoice.clear();
  audio.cancelVoice();
  syncMusic();
  saveDraft(session);
  indicator('recovering', '已暂停', 'warn');
  phase('训练已暂停，次数已保留。');
}

async function resumeCamera(session) {
  const attempt = session.resuming = Symbol();
  const valid = () => current === session && session.resuming === attempt && !document.hidden;
  phase('正在重新打开摄像头…', 'quiet');
  try {
    if (!await openCamera(session, valid)) return;
  } catch (error) {
    console.warn(error);
    if (valid()) stop('摄像头未能重新打开，已保留本组次数。', { kind: 'error' });
    return;
  }
  // Continue as a new stretch: no half swing, interval or timer time carries over.
  coach.clearCycle();
  session.tracker = new PoseTracker();
  session.lastRepTime = null;
  session.reason = null;
  session.feedback = null;
  session.pendingCue = null;
  session.unseenSince = null;
  session.rebase = true;
  session.previousTime = undefined;
  if (session.readyAt != null) session.readyAt += performance.now() - session.pausedAt;
  session.lastResult = session.lastCallback = performance.now();
  session.suspended = false;
  session.resuming = null;
  void keepAwake(session);
  recoverOutput();
  syncMusic();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && musicPreview) endMusicPreview();
  const session = current;
  if (!session) return;
  if (!session.url) {
    if (document.hidden) {
      if (session.running) pauseCamera(session);
      else stop('页面已切到后台，摄像头已关闭。');
    } else if (session.suspended) void resumeCamera(session);
    return;
  }
  if (document.hidden) {
    session.suspended = true;
    session.playAttempt = null;
    video.pause();
    countVoice.clear();
    audio.cancelVoice();
    syncMusic();
  } else if (session.suspended) {
    session.suspended = false;
    if (!session.playbackStarted || session.switchingEngine) return;
    session.lastResult = session.lastCallback = performance.now();
    syncMusic();
    void playRecording(session).catch(() => {
      if (current === session) stop('录像未能恢复，请重新选择录像。', { kind: 'error' });
    });
  }
});

// ?pose=gpu tries the GPU, ?pose=cpu only measures. Both add timings to the
// summary, to compare real phones before changing the default.
const poseTest = new URLSearchParams(location.search).get('pose');
function timingReport(session) {
  const times = [...session.inferenceTimes ?? []].sort((a, b) => a - b);
  if (!poseTest || !times.length) return '';
  const delay = audio.context?.outputLatency || audio.context?.baseLatency || 0;
  return ` 识别 ${stage.dataset.delegate} ${Math.round(times[times.length >> 1])} 毫秒/帧，声音输出延迟 ${Math.round(delay * 1000)} 毫秒。`;
}
let reportEngineProgress;
function getEngine(options) {
  enginePromise ??= startPoseEngine({ ...options, onProgress: value => reportEngineProgress?.(value) }).catch((error) => { enginePromise = null; throw error; });
  return enginePromise;
}

// Returns false if the request was overtaken while waiting for permission.
async function openCamera(session, valid) {
  const videoConstraints = { facingMode: { ideal: facing.querySelector(':checked').value }, frameRate: { ideal: 30 } };
  if (!mobileCamera) {
    videoConstraints.width = { ideal: 960 };
    videoConstraints.height = { ideal: 540 };
  }
  const streamRequest = navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
  const stream = await bounded(streamRequest, 20000, 'camera-permission-timeout').catch((error) => {
    streamRequest.then((late) => late.getTracks().forEach((track) => track.stop()), () => {});
    throw error;
  });
  if (!valid()) { stream.getTracks().forEach((track) => track.stop()); return false; }
  session.stream = stream;
  video.srcObject = stream;
  stream.getVideoTracks().forEach((track) => track.addEventListener('ended', () => {
    if (current === session && session.stream === stream) stop('摄像头已断开，请重新打开。', { kind: 'error' });
  }, { once: true }));
  await bounded(video.play(), 10000, 'Camera returned no playable frames');
  return valid();
}

async function start(file) {
  if (!practice.checked && !target.reportValidity()) return;
  endMusicPreview();
  stop('正在准备画面…');
  byId('timer').textContent = '00:00';
  activeGoal = practice.checked ? 5 : Number(target.value);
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
  source.textContent = file ? '本地录像' : '正在打开摄像头';
  byId('sourceIcon').dataset.source = file ? 'video' : 'camera';
  indicator('starting', '正在启动');
  showTraining('session');

  try {
    if (file) {
      session.url = URL.createObjectURL(file);
      session.sampler = new RecordingSampler();
      session.suspended = document.hidden;
      video.src = session.url;
      video.preload = 'auto';
    } else {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('secure-context');
      phase('请允许访问摄像头。');
      if (!await openCamera(session, () => current === session)) return;
    }

    video.onerror = () => { if (current === session) stop('无法读取画面，请重新尝试。', { kind: 'error' }); };
    // Lite is faster but guesses hips outside the picture and counts them.
    const engineRequest = getEngine({ compatibility: mobileCamera, quality: 'full', gpu: poseTest === 'gpu' });
    void engineRequest.catch(() => {});
    phase('准备中…', 'quiet');
    reportEngineProgress = value => {
      if (current === session && !session.running) {
        phase(value < 1 ? `正在下载动作识别 ${Math.floor(value * 100)}%` : '准备中…', 'quiet');
      }
    };
    indicator('loading', '准备中');
    if (!file) {
      stage.classList.add('active');
      source.textContent = '实时摄像头';
    }
    let engine = await engineRequest;
    if (current !== session) return;
    stage.dataset.engine = engine.background ? 'worker' : 'compatibility';
    stage.dataset.model = engine.quality;
    stage.dataset.delegate = engine.delegate;
    if (file) {
      session.playbackStarted = true;
      await playRecording(session);
    }
    if (current !== session) return;
    stage.classList.add('active');
    session.running = true;
    void audio.prefetch(mode.value, activeGoal);
    if (music.checked) void audio.loadMusic();
    void keepAwake(session);
    syncMusic();
    phase(file ? '正在分析录像' : '正在寻找身体位置。');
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
      if (session.suspended || session.switchingEngine) return;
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
    const finishRecording = () => {
      if (current !== session || session.processing) return;
      session.incompleteRecording = session.sampler.incomplete(video.currentTime * 1000);
      const message = session.incompleteRecording
        ? '录像结束，分析不完整。请使用画面连续、肩髋和手腕清晰可见的侧面录像重试。'
        : coach.count ? `录像结束。本组 ${coach.count} 次。` : '录像结束，未识别到完整摆动。请检查侧身角度和动作范围。';
      stop(message, { keepFrame: true, keepVoice: true });
    };
    // The media element can finish before the worker answers for the last frame.
    if (file) video.onended = () => {
      session.ended = true;
      finishRecording();
    };

    const schedule = () => {
      if (current !== session) return;
      session.frame = session.videoCallback ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
    };
    const frame = async (now, info) => {
      if (current !== session || session.processing) return;
      session.lastCallback = performance.now();
      const mediaTime = info?.mediaTime ?? video.currentTime;
      // A 34 ms threshold skips alternate frames on a 30 Hz camera.
      const frameDue = directCamera
        ? now - (session.lastSampleAt ?? -Infinity) >= 31
        : file ? mediaTime - (session.previousTime ?? -Infinity) >= .030
          : mediaTime !== session.previousTime;
      if (!session.suspended && video.readyState >= 2 && video.videoWidth && video.videoHeight && frameDue) {
        session.lastSampleAt = now;
        session.previousTime = mediaTime;
        session.processing = true;
        try {
          const inferenceStarted = performance.now();
          const frameInput = poseFrame(session.padded, !engine.background);
          const landmarks = await inferFrame(session, engine, frameInput.source, now);
          if (current !== session) return;
          // A worker may finish after the tab was hidden. Do not speak or
          // award a rep in the background. Resume on the next decoded frame.
          if (session.suspended && !session.ended && !video.ended) {
            schedule();
            return;
          }
          session.lastResult = performance.now();
          if (poseTest) (session.inferenceTimes ??= []).push(session.lastResult - inferenceStarted);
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
          if (session.rebase) {
            // A reopened camera starts its clock again.
            session.rebase = false;
            session.mediaShift = (session.sampleTime ?? 0) + 5000 - mediaTime * 1000;
          }
          const sampleTime = directCamera ? now - session.startedAt : mediaTime * 1000 + (session.mediaShift ?? 0);
          session.sampleTime = sampleTime;
          const result = session.tracker.sample(restoreLandmarks(landmarks, frameInput.viewport), video.videoWidth, video.videoHeight, sampleTime);
          if (file) {
            const rate = session.sampler.observe(sampleTime, result.reason, session.lastResult - inferenceStarted, video.playbackRate);
            if (rate !== video.playbackRate) {
              video.playbackRate = rate;
              byId('sourceIcon').title = `录像播放 ${rate}×`;
            }
          }
          drawPose(result.pose);
          describeTracking(session, result.reason, sampleTime);
          const outcome = coach.update(result.incomplete ? null : result.pose, sampleTime);
          if (outcome?.type === 'rep') {
            clearTimeout(session.showAt);
            session.forecast = null;
          }
          const frameTime = file ? now : info?.captureTime ?? now - captureDelay;
          followForecast(session, coach.forecast, sampleTime, frameTime);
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
          if (file) video.pause();
          indicator('recovering', '正在恢复', 'warn');
          phase('正在恢复，次数已保留。');
          try {
            engine = await getEngine({ compatibility: true });
            if (current !== session) return;
            stage.dataset.engine = 'compatibility';
            stage.dataset.model = engine.quality;
            coach.clearCycle();
            withdrawForecast(session);
            session.tracker = new PoseTracker();
            session.lastCallback = performance.now();
            session.lastResult = session.lastCallback;
            session.switchingEngine = false;
            if (file) {
              await playRecording(session);
              if (current === session) syncMusic();
            }
          } catch {
            if (current === session) stop('无法继续计数，请重新打开画面。', { kind: 'error' });
            return;
          }
        } finally {
          session.processing = false;
        }
      }
      if (file && (session.ended || video.ended)) finishRecording();
      else schedule();
    };
    if (file && video.ended) finishRecording();
    else schedule();
  } catch (error) {
    if (current !== session) return;
    console.error(error);
    const failures = {
      NotAllowedError: '摄像头权限未开启。请允许这个网站访问摄像头后重试。',
      NotFoundError: '没有检测到摄像头。请连接摄像头后重试。',
      NotReadableError: '无法打开摄像头，请检查是否被其他应用占用。'
    };
    const cause = error.message === 'camera-permission-timeout' ? '等待摄像头授权超时。请检查浏览器的摄像头权限后重试。'
      : error.message === 'secure-context' ? '摄像头需要通过 HTTPS 或 localhost 打开。'
      : error.name === 'DownloadError' ? '动作识别下载中断，请检查网络后重试。'
      : failures[error.name] ?? (stage.classList.contains('active') ? '无法开始计数，请刷新后重试。' : '无法启动训练，请检查摄像头后重试。');
    stop(cause, { kind: 'error' });
  }
}

byId('camera').onclick = () => { audio.unlock(mode.value); void start(); };
// Only for verify-browser.mjs: ?replay counts reference recordings, so every
// release is checked against real swings. The page itself offers no recordings.
if (new URLSearchParams(location.search).has('replay')) {
  const input = document.createElement('input');
  Object.assign(input, { id: 'videoFile', type: 'file', hidden: true });
  input.onchange = () => {
    const [file] = input.files;
    input.value = '';
    audio.unlock(mode.value);
    if (file) void start(file);
  };
  document.body.append(input);
}
byId('stop').onclick = () => stop('已停止，保留本组次数。');
byId('back').onclick = () => {
  stop('设定目标后，打开摄像头。');
  coach.count = 0;
  renderCount();
  training.hidden = true;
  setup.hidden = false;
  if (outputPaused) soundStatus.textContent = '声音暂停，可点试听恢复。';
  byId('camera').focus({ preventScroll: true });
};
for (const [id, shift] of [['decrease', -1], ['increase', 1]]) {
  byId(id).onclick = () => {
    const value = Number.isInteger(target.valueAsNumber) ? target.valueAsNumber : activeGoal;
    target.value = Math.max(Number(target.min), Math.min(Number(target.max), value + shift));
    target.dispatchEvent(new Event('input'));
  };
}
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
    const { min } = group.dataset;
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
let previewId = 0;
mode.onchange = () => {
  previewId++;
  countVoice.clear();
  audio.cancelVoice();
  soundStatus.textContent = '';
  packWarning = '';
  outputPaused = false;
  updateAudioNotice();
  syncMusic();
};
let previousVoice = mode.value;
reader.onchange = () => {
  if (reader.checked) previousVoice = mode.value;
  mode.value = reader.checked ? 'off' : previousVoice;
  mode.disabled = reader.checked;
  byId('count').setAttribute('aria-live', reader.checked ? 'polite' : 'off');
  mode.onchange();
};
practice.onchange = () => {
  byId('camera').lastChild.textContent = practice.checked ? '试练 5 次' : '开始训练';
  byId('camera').setAttribute('aria-label', practice.checked ? '打开摄像头，试练 5 次' : '打开摄像头，开始训练');
  document.querySelector('.goal-setting').inert = practice.checked;
};
byId('audioSettings').onclick = () => {
  const control = reader.checked ? reader : mode;
  control.scrollIntoView({block:'center'});
  control.focus({preventScroll:true});
};
// Keep a single preview control reachable above the mobile launch bar.
const compact = matchMedia('(max-width:900px) and (min-height:501px)');
function placePreview() {
  const bar = document.querySelector('.quick-audio');
  const controls = document.querySelector('.sound-controls');
  (compact.matches ? bar : controls).append(byId('testSound'));
  if (compact.matches) bar.after(soundStatus);
  else document.querySelector('.settings-list').append(soundStatus);
}
compact.addEventListener('change', placePreview);
placePreview();
byId('testSound').onclick = async () => {
  const id = ++previewId;
  const language = mode.value;
  const valid = () => id === previewId && !current && !setup.hidden;
  soundStatus.textContent = '正在准备试听…';
  try {
    await audio.unlock(language);
    if (!valid() || audio.packs.get(language)?.failed) return;
    if (!audio.preview(language)) {
      soundStatus.textContent = '声音未启动，请检查设备后重试。';
      return;
    }
    soundStatus.textContent = language === 'beep' ? '正在试听提示音。' : '正在试听教练语音。';
    await (audio.finished || new Promise(resolve => setTimeout(resolve, 350)));
    if (valid()) soundStatus.textContent = '';
  } catch {
    if (valid()) soundStatus.textContent = '试听失败，请重试。';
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
// Choosing a track plays three bars of it.
function endMusicPreview() {
  clearTimeout(musicPreview);
  musicPreview = null;
  syncMusic();
}
musicTrack.onchange = () => {
  const { value } = musicTrack.querySelector(':checked');
  try { localStorage.setItem(trackPreference, value); } catch {}
  audio.chooseMusic(value);
  clearTimeout(musicPreview);
  musicPreview = setTimeout(endMusicPreview, 9000);
  void audio.unlock('off');
  syncMusic();
};
try {
  const saved = musicTrack.querySelector(`[value="${CSS.escape(localStorage.getItem(trackPreference) ?? '')}"]`);
  if (saved) {
    saved.checked = true;
    audio.chooseMusic(saved.value);
  }
} catch {}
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
let lastResult;
let records = []; // everything kept on this device
let sessions = []; // what the person using it may see
let stored = true;
let account = null;
try { if (validConfig(cloud)) account = new Account(cloud); } catch (error) { console.error(error); }
function readSessions() {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey) || '[]');
    if (!Array.isArray(saved)) throw new Error('Invalid training log');
    records = saved.filter(valid);
    stored = true;
  } catch { records = []; stored = false; }
  sessions = visible(records, account?.user);
}
window.addEventListener('storage', event => {
  if (historyDialog.open && (event.key === historyKey || event.key === null)) listSessions();
  if (account && event.key !== historyKey) showAccount();
});

function secondsFor(session) {
  if (!session.running) return 0;
  const now = session.suspended && session.pausedAt ? session.pausedAt : performance.now();
  const value = session.url ? video.currentTime : session.readyAt == null ? 0 : (now-session.readyAt)/1000;
  return Number.isFinite(value) ? Math.max(0,value) : 0;
}

function clockText(seconds) {
  const s = Math.floor(seconds);
  return [Math.floor(s/60),s%60].map(n=>String(n).padStart(2,'0')).join(':');
}

// Never merge against a snapshot from when this tab was opened.
async function changeRecords(change, discardDamaged) {
  function write() {
    readSessions();
    if (!stored && !discardDamaged) return false;
    const next = change(records);
    if (next.length) localStorage.setItem(historyKey,JSON.stringify(next));
    else localStorage.removeItem(historyKey);
    readSessions();
    return true;
  }
  try {
    return navigator.locks ? await navigator.locks.request(historyKey, write) : write();
  } catch { return false; }
}

function updateHistory(item, replacedAt) {
  const user = account?.user;
  return item ? changeRecords(all => add(all, item, user, replacedAt)) : changeRecords(all => clear(all, user), true);
}

// One tab at a time talks to the account, so that a sync cannot bring back
// records that are being cleared.
const alone = work => navigator.locks ? navigator.locks.request('swing-sync', work) : work();

let syncing;
function sync() {
  const user = account?.user;
  if (!user) return Promise.resolve(false);
  const run = alone(async () => {
    readSessions();
    const items = pending(records, user);
    await account.upload(user, items);
    const online = await account.download(user);
    if (account.user !== user) return false;
    return changeRecords(all => merge(all, user, items, online));
  });
  syncing = run;
  showAccount();
  return run.then(ok => {
    syncError = '';
    return ok;
  }, error => {
    syncError = accountMessage(error);
    return false;
  }).finally(() => {
    if (syncing === run) syncing = null;
    showAccount();
    if (historyDialog.open && byId('clearConfirm').hidden) listSessions();
  });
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
  byId('again').textContent = kind==='error' ? '重新尝试' : '再练一组';
}

// A phone may discard a hidden page without any event. Keep the paused set.
const draftKey = 'swing-draft-v1';
function saveDraft(session) {
  if (practice.checked || !coach.count) return;
  session.draftAt ??= Date.now();
  try { localStorage.setItem(draftKey, JSON.stringify({ ...summarize(session), at: session.draftAt })); } catch {}
}

function recoverDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey));
    localStorage.removeItem(draftKey);
    if (Number.isInteger(draft?.count) && draft.count > 0) return updateHistory(draft, draft.at);
  } catch {}
}

function summarize(session) {
  const item = {at:Date.now(),count:coach.count,target:activeGoal,seconds:secondsFor(session),file:Boolean(session.url)};
  // Use time between valid reps. Exclude setup time and breaks of four seconds or more.
  const times = session.intervals;
  if (times.length) {
    const meanPace = gaps => Math.round(60000*gaps.length / gaps.reduce((sum,gap)=>sum+gap,0));
    item.average = meanPace(times);
    const stride = Math.ceil(times.length/40);
    item.paces = [];
    for(let i=0;i<times.length;i+=stride) item.paces.push(meanPace(times.slice(i,i+stride)));
  }
  return item;
}

function finishSet(session,kind) {
  clearInterval(session.clock);
  const item = summarize(session);
  displayResult(item,kind);
  const title = byId('resultTitle');
  const notice = byId('saveNotice');
  const noStart = !session.running || (!session.url && !item.count && session.readyAt == null);
  byId('statistics').hidden = noStart || !!session.incompleteRecording;
  title.classList.toggle('achieved', kind === 'goal');
  if (noStart) title.textContent = kind === 'error' ? '未能启动' : '已取消';
  else if (session.incompleteRecording) title.textContent = '录像分析不完整';
  else if (practice.checked && kind !== 'error') title.textContent = kind === 'goal' ? '试练完成' : '试练小结';
  title.setAttribute('aria-describedby', byId('statistics').hidden ? 'status' : 'totalReps resultGoal');
  if (session.incompleteRecording) notice.textContent = '本段未保存，请重新分析。';
  else if (practice.checked) notice.textContent = '试练不计入训练记录。';
  else if (session.running && item.count > 0) {
    notice.textContent = '正在保存…';
    updateHistory(item, session.draftAt).then(ok => {
      if (ok && session.draftAt) {
        try { localStorage.removeItem(draftKey); } catch {}
      }
      if (lastResult !== item) return;
      notice.textContent = ok ? '已保存到本机训练记录。' : '保存失败，请检查浏览器存储权限。';
      if (ok && account?.user) sync().then(online => {
        if (lastResult === item) notice.textContent = online ? '已保存到账号。' : '已保存到本机，联网后会同步到账号。';
      });
    });
  }
  lastResult = item;
}

byId('again').onclick = () => byId('camera').click();
function listSessions() {
  readSessions();
  const list = byId('sessions');
  list.replaceChildren();
  byId('storageHint').textContent = !stored ? '浏览器存储不可用，记录可能无法保存。'
    : account?.user ? '账号里最近 100 组，不保存视频。' + (pending(records, account.user).length ? '有记录等待同步。' : '')
    : records.length > sessions.length ? '账号里的记录登录后显示。未登录时在本机保留最近 30 组。'
    : '仅在本机保留最近 30 组，不保存视频。';
  byId('clearText').textContent = account?.user ? '清空账号里的全部训练记录？其他设备上的也会清空，此操作无法撤销。' : '清空本机的训练记录？此操作无法撤销。';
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
byId('history').onclick = () => { listSessions(); historyDialog.showModal(); void sync(); };
byId('closeLog').onclick = () => historyDialog.close();
byId('clearLog').onclick = () => {
  byId('clearLog').hidden = true;
  byId('clearConfirm').hidden = false;
  byId('cancelClear').focus();
};
byId('cancelClear').onclick = () => { listSessions(); byId('clearLog').focus(); };
byId('confirmClear').onclick = async () => {
  byId('confirmClear').disabled = true;
  let failure = '清空失败，请检查浏览器存储权限后重试。';
  const user = account?.user;
  const cleared = user ? await alone(async () => {
    await account.clearRecords(user);
    return updateHistory(null);
  }).catch(error => { failure = '清空失败。' + accountMessage(error); return false; }) : await updateHistory(null);
  byId('confirmClear').disabled = false;
  listSessions();
  if (!cleared) byId('storageHint').textContent = failure;
  byId('closeLog').focus();
};

// Accounts are optional: training never waits for any of this.
const accountDialog = byId('accountDialog');
let syncError = '';
let address = '';
let resendAt = 0;
let resendTimer;

function accountMessage(error) {
  return ({
    offline: '连不上服务器，请检查网络后重试。',
    too_many: '操作太频繁，请过几分钟再试。',
    over_email_send_rate_limit: '验证码发送太频繁，请过几分钟再试。',
    otp_expired: '验证码不对或已过期，请检查或重新发送。',
    email_address_invalid: '这个邮箱地址无法使用，请检查。',
    email_address_not_authorized: '现在还不能给这个邮箱发验证码，请稍后再试。',
    validation_failed: '请检查填写的内容。',
    signed_out: '登录已过期，请重新登录。'
  })[error?.code] ?? '暂时没有成功，请稍后重试。';
}

function showAccount() {
  if (!account) return;
  const { user, email } = account;
  byId('account').hidden = false;
  byId('accountLabel').textContent = user ? '账号' : '登录';
  byId('accountTitle').textContent = user ? '我的账号' : '登录';
  byId('emailForm').hidden = Boolean(user || address);
  byId('codeForm').hidden = Boolean(user || !address);
  byId('profile').hidden = !user;
  byId('sentTo').textContent = address;
  byId('profileEmail').textContent = email ?? '';
  if (user) {
    readSessions();
    const waiting = pending(records, user).length;
    byId('syncState').textContent = syncing ? '正在同步…' : syncError
      || (waiting ? waiting + ' 组记录等待同步。' : '训练记录已同步。');
  }
  byId('syncNow').disabled = Boolean(syncing);
}

function countdown() {
  clearTimeout(resendTimer);
  const left = Math.ceil((resendAt - Date.now()) / 1000);
  byId('resend').disabled = left > 0;
  byId('resend').textContent = left > 0 ? left + ' 秒后可重发' : '重新发送';
  if (left > 0) resendTimer = setTimeout(countdown, 1000);
}

// Runs one account action: buttons wait for it and its problem is shown.
async function accountAction(work, waiting) {
  const status = byId('accountStatus');
  const buttons = [...accountDialog.querySelectorAll('button:not(#closeAccount)')].filter(button => !button.disabled);
  for (const button of buttons) button.disabled = true;
  status.textContent = waiting;
  let done = '';
  try { done = await work() ?? ''; } catch (error) { done = accountMessage(error); }
  for (const button of buttons) button.disabled = false;
  showAccount();
  countdown();
  status.textContent = done;
}

async function sendCode(email) {
  await account.requestCode(email);
  address = email;
  resendAt = Date.now() + 60000;
}

function askDelete(open) {
  byId('deleteAccount').hidden = open;
  byId('deleteConfirm').hidden = !open;
}

if (account) {
  byId('account').onclick = () => {
    byId('accountStatus').textContent = '';
    askDelete(false);
    showAccount();
    accountDialog.showModal();
    if (!account.user) byId(address ? 'code' : 'email').focus();
  };
  byId('closeAccount').onclick = () => accountDialog.close();
  byId('emailForm').onsubmit = async event => {
    event.preventDefault();
    await accountAction(() => sendCode(byId('email').value.trim()), '正在发送…');
    if (address) byId('code').focus();
  };
  byId('resend').onclick = () => accountAction(async () => { await sendCode(address); return '新验证码已发送，请用最新的一封。'; }, '正在发送…');
  byId('changeEmail').onclick = () => { address = ''; byId('code').value = ''; byId('accountStatus').textContent = ''; showAccount(); byId('email').focus(); };
  byId('codeForm').onsubmit = event => {
    event.preventDefault();
    accountAction(async () => {
      await account.signIn(address, byId('code').value.replace(/\s/g, ''));
      address = '';
      resendAt = 0;
      byId('code').value = '';
      void sync();
      return '登录成功。';
    }, '正在登录…');
  };
  byId('syncNow').onclick = () => void sync();
  byId('signOut').onclick = () => accountAction(async () => {
    const { user } = account;
    await sync();
    readSessions();
    const waiting = pending(records, user).length;
    await account.signOut();
    await changeRecords(all => signedOut(all, user));
    return waiting ? '已退出登录。' + waiting + ' 组记录还没同步，下次登录这个账号时会上传。' : '已退出登录。';
  }, '正在退出…');
  byId('deleteAccount').onclick = () => { askDelete(true); byId('cancelDelete').focus(); };
  byId('cancelDelete').onclick = () => { askDelete(false); byId('deleteAccount').focus(); };
  byId('confirmDelete').onclick = () => accountAction(async () => {
    const { user } = account;
    await alone(async () => {
      await account.remove(user);
      await changeRecords(all => all.filter(item => item.owner !== user));
    });
    askDelete(false);
    return '账号和训练记录已删除。';
  }, '正在删除…');
  window.addEventListener('online', () => void sync());
}
showAccount();
void Promise.resolve(recoverDraft()).then(sync);
