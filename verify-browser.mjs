import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium, webkit } from 'playwright';

const mime = { '.html': 'text/html', '.mjs': 'text/javascript', '.json': 'application/json', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.webm': 'video/webm', '.css': 'text/css', '.js': 'text/javascript' };
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const route = pathname === '/' ? '/index.html' : pathname;
  try {
    const body = await readFile(route === '/test-portrait.webm' ? '/tmp/swing-portrait.webm' : join('dist', route));
    response.writeHead(200, { 'content-type': mime[extname(route)] ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
// Keep camera and audio regression runs short while exercising real 50+ goals.
async function seedCount(page, count) {
  await page.evaluate(async (count) => {
    const { SwingCoach } = await import('/coach.mjs?v=apex1');
    const update = SwingCoach.prototype.update;
    SwingCoach.prototype.update = function (...args) {
      this.count = count;
      SwingCoach.prototype.update = update;
      return update.apply(this, args);
    };
  }, count);
}

// Offsets as passed to start(): relative to the part holding the clip.
const voiceGuide = page => page.evaluate(async () => {
  const [index, { size, parts }] = await Promise.all(['zh', 'zh-parts'].map(name => fetch('/audio/' + name + '.json').then(r => r.json())));
  return Object.fromEntries(Object.entries(index).map(([key, [offset, duration]]) =>
    [key, [offset - parts[/^\d+$/.test(key) ? Math.ceil(key / size) : 'cues'], duration]]));
});

async function verifyWorkoutRecovery(browser, url) {
  const context = await browser.newContext({viewport:{width:375,height:667}});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    // Real Web Audio clock/suspension, simulated OS output change and gesture policy.
    window.playedOffsets = [];
    window.AudioContext = class extends AudioContext {
      constructor(options) { super(options); window.output = this; }
      resume() { return window.blockResume ? Promise.reject(new Error('gesture required')) : super.resume(); }
      createBufferSource() {
        const source = super.createBufferSource();
        const start = source.start.bind(source);
        source.start = (...args) => { window.playedOffsets.push(args[1]); start(...args); };
        return source;
      }
    };
  });
  await page.goto(url + '/?replay');
  const click = id => page.locator('#' + id).click();
  const read = id => page.locator('#' + id).textContent();
  const history = () => page.evaluate(() => JSON.parse(localStorage.getItem('swing-sessions-v1') || '[]'));
  const saveClip = async () => {
    await page.locator('#videoFile').setInputFiles('/tmp/swing-side.mp4');
  };
  await page.selectOption('#sound','beep');
  await click('testSound');
  await page.waitForFunction(() => document.querySelector('#soundStatus').textContent.includes('试听提示音'));
  await page.waitForFunction(() => !document.querySelector('#soundStatus').textContent);
  let attempts = 0;
  await page.route('**/audio/zh-1.mp3*', r => ++attempts === 1 ? r.abort() : r.continue());
  await page.selectOption('#sound','zh');
  await click('testSound');
  await page.waitForFunction(() => document.querySelector('#soundStatus').textContent.includes('暂用提示音'));
  await click('testSound');
  await page.waitForFunction(() => document.querySelector('#soundStatus').textContent.includes('试听教练'));
  assert.equal(attempts, 2);
  await click('reader');
  assert.equal(await page.inputValue('#sound'),'off');
  assert.equal(await page.getAttribute('#count','aria-live'),'polite');
  await click('reader');
  assert.equal(await page.inputValue('#sound'),'zh');
  await click('camera');
  await page.waitForSelector('#again');
  assert.equal(await page.isVisible('#statistics'),false);
  assert.match(await read('status'),/权限/);
  await click('back');
  await page.locator('#videoFile').setInputFiles({name:'broken.mp4',mimeType:'video/mp4',buffer:Buffer.from('broken')});
  await page.waitForSelector('#again');
  assert.equal(await page.isVisible('#statistics'),false);
  await click('back');
  await click('practice');
  await saveClip();
  await page.waitForFunction(() => document.querySelector('#feed').currentTime > 2);
  const background = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', {value,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    return document.querySelector('#feed').currentTime;
  },hidden);
  const pausedAt = await background(true);
  await page.waitForTimeout(450);
  assert.equal(await page.locator('#feed').evaluate(v=>v.currentTime),pausedAt);
  await background(false);
  await page.waitForSelector('#again',{timeout:45000});
  assert.equal(await read('totalReps'),'5');
  assert.equal(await read('resultTitle'),'试练完成');
  assert.deepEqual(await history(),[]);
  await click('back');
  await click('practice');
  const guide = await voiceGuide(page);
  await page.evaluate(async () => {
    window.playedOffsets = [];
    window.blockResume = true;
    await window.output.suspend();
  });
  await saveClip();
  await page.waitForSelector('#retryAudio');
  await page.waitForFunction(() => document.querySelector('#count').value === '1');
  await page.evaluate(() => {
    window.blockResume = false;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  await page.waitForFunction(offset => window.playedOffsets.includes(offset), guide['1'][0]);
  await page.waitForSelector('#retryAudio',{state:'hidden'});
  await page.waitForSelector('#again',{timeout:45000});
  const offsets = await page.evaluate(() => window.playedOffsets);
  // The first-rep praise is finished before counting goes on, so 2 may pass.
  for (let i = 1; i <= 5; i++) {
    const times = offsets.filter(t => t === guide[i][0]).length;
    assert.ok(times === 1 || (i === 2 && times === 0), 'one count after device change: ' + i);
  }
  console.log('PASS: suspended Web Audio resumes pending rep once after repeated devicechange');
  await page.waitForFunction(()=>document.querySelector('#saveNotice').textContent.includes('已保存'));
  assert.deepEqual((await history()).map(x=>x.count),[5]);
  await click('back');
  const other = await context.newPage();
  await other.goto(url);
  await other.click('#history');
  await other.click('#clearLog');
  await other.click('#confirmClear');
  await other.waitForSelector('#clearLog',{state:'hidden'});
  await other.waitForFunction(()=>!localStorage.getItem('swing-sessions-v1'));
  await page.bringToFront();
  await saveClip();
  await page.waitForFunction(() => document.querySelector('#feed').currentTime > 1);
  await page.evaluate(async () => {
    window.blockResume = true;
    await window.output.suspend();
  });
  await page.waitForSelector('#retryAudio');
  await page.evaluate(() => { window.blockResume = false; });
  await click('retryAudio');
  await page.waitForFunction(() => window.output.state === 'running');
  await page.waitForSelector('#retryAudio',{state:'hidden'});
  await page.waitForSelector('#again',{timeout:45000});
  await page.waitForFunction(()=>document.querySelector('#saveNotice').textContent.includes('已保存'));
  assert.deepEqual((await history()).map(x=>x.count),[5]);
  await other.waitForSelector('#sessions article');
  assert.equal(await other.locator('#sessions article').count(),1);
  // A closed context cannot be resumed. Keep completion across a new
  // context and offer recovery even after switching to the summary.
  await click('back');
  await click('practice');
  await saveClip();
  await page.waitForFunction(() => document.querySelector('#count').value === '3');
  await page.evaluate(async () => {
    await window.output.close();
    window.playedOffsets = [];
  });
  await page.waitForSelector('#again',{timeout:45000});
  await click('retryAudio');
  await page.waitForFunction(offset => window.playedOffsets.includes(offset), guide.done[0]);
  assert.deepEqual(await page.evaluate(() => window.playedOffsets), [guide['5'][0],guide.done[0]]);
  assert.equal(await page.isVisible('#retryAudio'),false);
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('PASS: retry, reader, denied camera, invalid file, 5-rep trial, background, cross-tab deletion');
}

// Accounts against a stand-in for Supabase that enforces who owns what.
function fakeCloud() {
  const people = new Map();
  let rows = [];
  let online = true;
  const reply = (status, data) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: data === undefined ? '' : JSON.stringify(data) });
  async function answer(route) {
    const request = route.request();
    if (!online) return route.abort('internetdisconnected');
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization',
        'access-control-allow-methods': 'GET,POST,DELETE' } });
    }
    const { pathname, searchParams } = new URL(request.url());
    const body = request.postDataJSON();
    const user = request.headers().authorization?.slice('Bearer '.length + 'access-'.length);
    if (pathname === '/auth/v1/otp') return route.fulfill(reply(200, {}));
    if (pathname === '/auth/v1/verify') {
      if (body.token !== '123456') return route.fulfill(reply(403, { error_code: 'otp_expired' }));
      const id = 'id-' + body.email;
      people.set(id, body.email);
      return route.fulfill(reply(200, { access_token: 'access-' + id, refresh_token: 'refresh-' + id, expires_in: 3600, user: { id, email: body.email } }));
    }
    if (pathname === '/auth/v1/logout') return route.fulfill(reply(204));
    if (!people.has(user)) return route.fulfill(reply(401, { code: 'PGRST301' }));
    if (pathname === '/rest/v1/rpc/delete_account') {
      people.delete(user);
      rows = rows.filter(row => row.user_id !== user);
      return route.fulfill(reply(204));
    }
    if (request.method() === 'POST') {
      assert.ok(body.every(row => row.user_id === user), 'only own records are sent');
      for (const row of body) if (!rows.some(old => old.user_id === user && old.at === row.at)) rows.push(row);
      return route.fulfill(reply(201));
    }
    if (request.method() === 'DELETE') {
      const at = searchParams.get('at')?.slice(3);
      rows = rows.filter(row => row.user_id !== user || (at && row.at !== Number(at)));
      return route.fulfill(reply(204));
    }
    return route.fulfill(reply(200, rows.filter(row => row.user_id === user).sort((a, b) => b.at - a.at)));
  }
  return { rows: () => rows, people, connect: value => { online = value; }, async open(browser, url, saved = []) {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'zh-CN' });
    await context.route('**/cloud.mjs*', route => route.fulfill({ contentType: 'text/javascript',
      body: "export const cloud = { url: 'https://demo.supabase.co', key: 'sb_publishable_demo' };" }));
    await context.route('https://demo.supabase.co/**', answer);
    const page = await context.newPage();
    page.problems = [];
    page.on('pageerror', error => page.problems.push(error.message));
    await page.goto(url);
    if (saved.length) {
      await page.evaluate(value => localStorage.setItem('swing-sessions-v1', JSON.stringify(value)), saved);
      await page.reload();
    }
    return page;
  } };
}

async function verifyAccounts(browser, url) {
  const plain = await browser.newPage();
  await plain.goto(url);
  assert.equal(await plain.isVisible('#account'), false, 'no sign-in without a configured project');
  await plain.close();

  const cloud = fakeCloud();
  const made = (at, count) => ({ at: Date.UTC(2026, 11, 1) + at * 60000, count, target: 20, seconds: 30, average: 40, paces: [40, 41, 39], file: false });
  const status = (page, text) => page.waitForFunction(value => document.querySelector('#accountStatus').textContent.includes(value), text);
  const count = async page => {
    await page.click('#history');
    await page.waitForTimeout(300);
    const n = await page.locator('#sessions article').count();
    await page.click('#closeLog');
    return n;
  };
  async function signIn(page, email) {
    await page.click('#account');
    await page.fill('#email', email);
    await page.click('#emailForm .primary');
    await page.waitForSelector('#codeForm:not([hidden])');
    assert.equal(await page.isDisabled('#resend'), true);
    await page.fill('#code', '999999');
    await page.click('#codeForm .primary');
    await status(page, '验证码不对或已过期');
    await page.fill('#code', '123 456');
    await page.click('#codeForm .primary');
    await status(page, '登录成功');
    await page.waitForFunction(() => document.querySelector('#syncState').textContent.includes('已同步'));
  }

  const phone = await cloud.open(browser, url, [made(2, 12), made(1, 11)]);
  const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits(), 'the header fits a small phone');
  await phone.screenshot({ path: '/tmp/ux-account-setup.png' });
  await phone.click('#account');
  await phone.screenshot({ path: '/tmp/ux-account-email.png' });
  await phone.click('#closeAccount');
  await signIn(phone, 'a@example.com');
  await phone.screenshot({ path: '/tmp/ux-account-profile.png' });
  assert.equal(cloud.rows().length, 2, 'records made before signing in are uploaded');
  await phone.click('#closeAccount');

  const tablet = await cloud.open(browser, url);
  await signIn(tablet, 'a@example.com');
  await tablet.click('#closeAccount');
  assert.equal(await count(tablet), 2, 'another device sees them');
  const stranger = await cloud.open(browser, url);
  await signIn(stranger, 'b@example.com');
  await stranger.click('#closeAccount');
  assert.equal(await count(stranger), 0);

  // Offline: clearing says so and keeps everything, new sets wait.
  cloud.connect(false);
  await tablet.click('#history');
  await tablet.click('#clearLog');
  await tablet.click('#confirmClear');
  await tablet.waitForFunction(() => document.querySelector('#storageHint').textContent.includes('连不上服务器'));
  assert.equal(await tablet.locator('#sessions article').count(), 2);
  await phone.evaluate(item => {
    const all = JSON.parse(localStorage.getItem('swing-sessions-v1'));
    localStorage.setItem('swing-sessions-v1', JSON.stringify([{ ...item, owner: 'id-a@example.com' }, ...all]));
  }, made(3, 13));
  await phone.click('#account');
  await phone.click('#signOut');
  await status(phone, '1 组记录还没同步');
  await phone.click('#closeAccount');
  assert.equal(await count(phone), 0, 'nothing of the account is shown after signing out');
  cloud.connect(true);
  await signIn(phone, 'a@example.com');
  assert.equal(cloud.rows().length, 3, 'the waiting set is uploaded at the next sign-in');
  await phone.click('#closeAccount');

  await tablet.click('#clearLog');
  await tablet.click('#confirmClear');
  await tablet.waitForFunction(() => !document.querySelector('#sessions article'));
  assert.equal(cloud.rows().length, 0);
  assert.equal(await count(phone), 0, 'cleared here, gone there');

  await phone.click('#account');
  await phone.click('#deleteAccount');
  await phone.screenshot({ path: '/tmp/ux-account-delete.png' });
  await phone.click('#confirmDelete');
  await status(phone, '已删除');
  assert.deepEqual([...cloud.people.values()], ['b@example.com']);
  assert.equal(await phone.isVisible('#emailForm'), true);
  assert.equal(await phone.evaluate(() => localStorage.getItem('swing-account-v1')), null);
  for (const page of [phone, tablet, stranger]) {
    assert.deepEqual(page.problems, []);
    await page.context().close();
  }
  console.log('PASS: sign-in by code, sync across devices, offline, clearing, sign-out and account deletion');
}

// A phone call or a glance at another app must not end a live set.
async function verifyCameraPause(browser, url) {
  const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.locks = [];
    window.spoken = [];
    navigator.wakeLock.request = async () => {
      const lock = { released: false, async release() { this.released = true; } };
      window.locks.push(lock);
      return lock;
    };
    const start = AudioBufferSourceNode.prototype.start;
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (!this.loop) window.spoken.push(this.spoken = { offset: args[1], at: args[0] });
      return start.apply(this, args);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      if (this.spoken && this.context.currentTime < this.spoken.at) this.spoken.withdrawn = true;
      return stop.apply(this, args);
    };
  });
  await page.goto(url);
  await page.locator('#target').fill('8');
  await page.locator('#camera').click();
  const background = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await page.waitForFunction(() => Number(document.querySelector('#count').value) >= 2, null, { timeout: 40000 });
  assert.equal(await page.evaluate(() => window.locks.filter(l => !l.released).length), 1, 'screen stays on');
  await page.waitForTimeout(500);
  await background(true);
  const paused = await page.evaluate(() => ({ count: document.querySelector('#count').value, stream: document.querySelector('#feed').srcObject,
    draft: JSON.parse(localStorage.getItem('swing-draft-v1')), held: window.locks.filter(l => !l.released).length }));
  assert.equal(paused.stream, null, 'the camera is off in the background');
  assert.equal(paused.held, 0);
  assert.equal(String(paused.draft.count), paused.count);
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#count').textContent(), paused.count);
  // Leaving again before the camera is back extends the same pause.
  await background(false);
  await background(true);
  const again = await page.evaluate(() => JSON.parse(localStorage.getItem('swing-draft-v1')));
  assert.equal(again.seconds, paused.draft.seconds, 'paused time is not training time');
  await background(false);
  await page.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent), null, { timeout: 45000 });
  assert.equal(await page.locator('#totalReps').textContent(), '8');
  await page.waitForFunction(() => document.querySelector('#saveNotice').textContent.includes('已保存'));
  const saved = await page.evaluate(() => [JSON.parse(localStorage.getItem('swing-sessions-v1')), localStorage.getItem('swing-draft-v1')]);
  assert.deepEqual(saved[0].map(item => item.count), [8], 'one record for the whole set');
  assert.equal(saved[1], null);
  const guide = await voiceGuide(page);
  const heard = await page.evaluate(() => window.spoken.filter(s => !s.withdrawn).map(s => s.offset));
  const phrases = ['ready', 'eggFirst', 'eggSteady', 'final'].filter(key => heard.includes(guide[key][0]));
  const times = Array.from({ length: 8 }, (_, i) => heard.filter(offset => offset === guide[i + 1][0]).length);
  assert.ok(times.every(count => count <= 1), 'no number is repeated: ' + times);
  assert.ok(times[7], 'the last rep is always counted aloud');
  assert.ok(times.filter(count => !count).length <= phrases.length * 2, 'numbers pass only during phrases: ' + times);
  // A page discarded while paused still leaves its set in the history.
  await page.evaluate(() => localStorage.setItem('swing-draft-v1', JSON.stringify({ at: 1, count: 3, target: 8, seconds: 9 })));
  await page.reload();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('swing-sessions-v1')).length === 2);
  assert.deepEqual(errors, []);
  await context.close();
  console.log('PASS: a live set pauses in the background, resumes, and repeats no number');
}

const browser = await chromium.launch({ channel: 'chromium', args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-video-capture=/tmp/swing-camera.y4m'
] });

try {
  const safariEngine = await webkit.launch();
  try {
    const safari = await safariEngine.newPage({
      viewport:{width:390,height:844}, isMobile:true, hasTouch:true,
      userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1'
    });
    safari.on('console', message => { if (['error','warning'].includes(message.type())) console.log('WebKit:', message.text()); });
    safari.on('pageerror', error => console.log('WebKit exception:', error.message));
    await safari.addInitScript(() => {
      const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        configurable:true, get() { return this.id === 'feed' && this.srcObject ? 0 : clock.get.call(this); },
        set:clock.set
      });
      navigator.mediaDevices.getUserMedia = async () => {
        const source = document.createElement('video');
        source.muted = true;
        source.playsInline = true;
        source.loop = true;
        source.src = URL.createObjectURL(await fetch('/test-portrait.webm').then(r=>r.blob()));
        await source.play();
        const surface = document.createElement('canvas');
        surface.width = source.videoWidth;
        surface.height = source.videoHeight;
        const ctx = surface.getContext('2d');
        const stream = surface.captureStream(24);
        function draw() {
          ctx.drawImage(source, 0, 0);
          if (stream.active) requestAnimationFrame(draw);
          else { source.pause(); URL.revokeObjectURL(source.src); }
        }
        draw();
        return stream;
      };
    });
    await safari.goto('http://127.0.0.1:' + server.address().port);
    await seedCount(safari, 48);
    await safari.locator('#camera').click();
    try {
      await safari.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent), null, {timeout:45000});
    } catch (error) {
      console.log('WebKit camera status', await safari.locator('#status').textContent());
      throw error;
    }
    assert.equal(await safari.locator('#count').textContent(), '50');
    console.log('PASS: WebKit portrait video stream counts with a frozen live video timestamp');
    await safari.close();
  } finally {
    await safariEngine.close();
  }

  const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 390, height: 844 } });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('Page exception:', error.message));
  page.on('console', (message) => { if (message.type() === 'error') console.log('Browser:', message.text()); });
  const coachModule = await readFile('dist/coach.mjs','utf8');
  await page.route('**/coach.mjs?v=apex1', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: coachModule.replace('  update(pose, now) {', `  update(pose, now) {
    window.poseDebug?.push([Math.round(now), pose?.sideways ? [
      Number(pose.setup), Number(pose.bottom), Number(pose.upright),
      Number(pose.reach.toFixed(2)), Number(pose.height.toFixed(2)), Math.round(pose.lean), Math.round(pose.hipAngle)
    ] : pose ? 'front' : null, Number(this.attempt?.peak.toFixed(2)), this.count]);`)
  }));
  await page.goto('http://127.0.0.1:' + server.address().port + '/?replay');
  assert.equal(await page.title(), '壶铃摆动计数器');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  for (const viewport of [{width:320,height:720},{width:390,height:844},{width:1440,height:900}]) {
    await page.setViewportSize(viewport);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const button = await page.locator('#camera').boundingBox();
    assert.ok(button.y + button.height <= viewport.height, 'camera action is visible in the initial viewport');
    assert.ok(button.height >= 42);
    if (viewport.width !== 320) await page.screenshot({path: '/tmp/ux-' + viewport.width + '.png', fullPage: true});
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(() => {
    window.coachEvents = { rhythm: 0, looping: 0, voice: 0, clips: [], feedback: [], gains: [], milestones: [] };
    const voiceStart = AudioBufferSourceNode.prototype.start;
    const sourceStop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...arguments_) {
      if (this.loop) window.coachEvents.looping--;
      return sourceStop.apply(this, arguments_);
    };
    AudioBufferSourceNode.prototype.start = function (...arguments_) {
      if (this.loop) {
        window.coachEvents.rhythm++;
        window.coachEvents.looping++;
        return voiceStart.apply(this, arguments_);
      }
      window.coachEvents.voice++;
      window.coachEvents.clips.push(arguments_[1]);
      return voiceStart.apply(this, arguments_);
    };
    const setGain = AudioParam.prototype.setTargetAtTime;
    AudioParam.prototype.setTargetAtTime = function (value, ...arguments_) {
      window.coachEvents.gains.push(value);
      return setGain.call(this, value, ...arguments_);
    };
    const badge = document.querySelector('#celebration');
    new MutationObserver(() => window.coachEvents.milestones.push(badge.dataset.milestone))
      .observe(badge, { attributes: true, attributeFilter: ['data-milestone'] });
    const status = document.querySelector('#status');
    new MutationObserver(() => {
      const vid = document.querySelector('#feed');
      window.coachEvents.feedback.push([Number(vid.currentTime.toFixed(2)), status.textContent]);
    }).observe(status, { childList: true });
  });

  assert.equal(await page.locator('#training').isVisible(), false);
  await page.locator('#increase').click();
  assert.equal(await page.locator('#target').inputValue(), '51');
  await page.locator('#decrease').click();
  assert.equal(await page.locator('#target').inputValue(), '50');

  await page.getByRole('radio', {name:'后置'}).check();
  assert.equal(await page.getByRole('radio', {name:'后置'}).isChecked(), true);
  await page.getByRole('radio', {name:'前置'}).check();
  const preset = page.getByRole('button', {name:'100 次', exact:true});
  await preset.click();
  assert.equal(await page.locator('#target').inputValue(), '100');
  assert.equal(await preset.getAttribute('aria-pressed'), 'true');
  await page.locator('#music').uncheck();
  assert.equal(await page.locator('#musicVolume').isDisabled(), true);
  assert.equal(await page.getByRole('radio', { name: '冲刺' }).isDisabled(), true);
  await page.locator('#music').check();
  // Each choice is heard at once and only its own file is fetched.
  for (const [name, track] of [['冲刺', 'drive'], ['专注', 'focus'], ['力量', 'power']]) {
    const file = page.waitForResponse(response => response.url().includes('/audio/music-'));
    await page.getByRole('radio', { name, exact: true }).check();
    assert.match((await file).url(), new RegExp('music-' + track));
    await page.waitForFunction(() => window.coachEvents.looping === 1);
  }
  await page.locator('#music').uncheck();
  await page.waitForFunction(() => window.coachEvents.looping === 0);
  await page.locator('#music').check();
  await page.waitForTimeout(9200);
  assert.equal(await page.evaluate(() => window.coachEvents.looping), 0, 'the preview ends by itself');
  const slider = page.getByRole('slider', { name: '滑动选择目标次数' });
  const targetInput = page.locator('#target');
  const stageChoice = (name) => page.getByRole('radio', { name, exact: true });
  const goals = (name) => page.getByRole('group', {name}).getByRole('button').allTextContents();
  assert.deepEqual(await goals('新手快捷目标'), ['10', '20', '50', '100', '150', '200']);
  assert.equal(await page.getByRole('group', { name: '进阶快捷目标' }).isVisible(), false);
  await slider.press('End');
  assert.equal(await targetInput.inputValue(), '200');
  await stageChoice('进阶').check();
  assert.deepEqual(await goals('进阶快捷目标'), ['200 次', '300 次', '400 次', '500 次']);
  assert.equal(await targetInput.inputValue(), '200');
  await slider.press('End');
  assert.equal(await targetInput.inputValue(), '500');
  await page.locator('#increase').click();
  assert.equal(await targetInput.inputValue(), '500');
  await slider.press('ArrowLeft');
  assert.equal(await targetInput.inputValue(), '499');
  const sliderBox = await slider.boundingBox();
  assert.ok(sliderBox.height >= 44);
  await page.mouse.move(sliderBox.x + sliderBox.width - 10, sliderBox.y + sliderBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sliderBox.x + sliderBox.width * .6, sliderBox.y + sliderBox.height / 2, { steps: 12 });
  await page.mouse.up();
  const dragged = Number(await targetInput.inputValue());
  assert.ok(Number.isInteger(dragged) && dragged > 200 && dragged < 400);
  assert.equal(await slider.inputValue(), String(dragged));
  await slider.press('Home');
  await page.locator('#decrease').click();
  assert.equal(await targetInput.inputValue(), '200');
  await targetInput.fill('501');
  assert.equal(await targetInput.evaluate((input) => input.validity.rangeOverflow), true);
  await stageChoice('新手').check();
  await slider.press('Home');
  await page.locator('#decrease').click();
  assert.equal(await targetInput.inputValue(), '5');
  await targetInput.fill('4');
  assert.equal(await targetInput.evaluate((input) => input.validity.rangeUnderflow), true);
  await targetInput.fill('50.5');
  assert.equal(await targetInput.evaluate((input) => input.validity.stepMismatch), true);

  const returnToSetup = async () => {
    if (await page.locator('#back').isVisible()) await page.locator('#back').click();
    assert.equal(await page.locator('#setup').isVisible(), true);
  };

  await page.locator('#target').fill('0');
  await page.locator('#camera').click();
  assert.equal(await page.locator('#target').evaluate((element) => element.validity.valid), false);
  assert.equal(await page.locator('#stop').isDisabled(), true);
  await page.locator('#target').fill('50');

  const sampleVoice = async (language) => {
    await page.locator('#sound').selectOption(language);
    await page.locator('#testSound').click();
    const before = await page.evaluate(() => window.coachEvents.voice);
    await page.waitForFunction(async (language) => {
      const [{ TrainingAudio }, response] = await Promise.all([import('/sound.mjs'), fetch('/audio/' + language + '.json')]);
      return Boolean(TrainingAudio && response.ok && Object.keys(await response.json()).length >= (language === 'zh' ? 50 : 57));
    }, language);
    for (let n = 0; n < 6; n++) {
      await page.locator('#testSound').click();
      if (await page.evaluate(() => window.coachEvents.voice) > before) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.fail('No decoded coach voice played for ' + language);
  };
  await sampleVoice('zh');
  await sampleVoice('en');
  await page.locator('#sound').selectOption('zh');

  const playback = async (name, goal) => {
    await returnToSetup();
    await stageChoice(goal > 200 ? '进阶' : '新手').check();
    await page.locator('#target').fill(String(goal));
    await page.evaluate(() => { window.coachEvents.feedback = []; window.coachEvents.clips = []; window.coachEvents.milestones = []; window.poseDebug = []; });
    await page.locator('#videoFile').setInputFiles('/tmp/swing-' + name + '.mp4');
    await page.waitForFunction(() => /录像结束|目标达成|无法|中断/.test(document.querySelector('#status').textContent), null, { timeout: 25000 });
    assert.match(await page.locator('#status').textContent(), /录像结束|目标达成/);
    if ((await page.locator('#status').textContent()).includes('目标达成')) {
      const offset = (await voiceGuide(page))[goal === 50 ? 'fifty' : goal === 100 ? 'hundred' : 'done'][0];
      await page.waitForFunction((offset) => window.coachEvents.clips.at(-1) === offset, offset, {timeout:8000});
    }
    const count = Number(await page.locator('#count').textContent());
    const events = await page.evaluate(() => window.coachEvents);
    console.log(name, 'goal', goal, 'count', count, JSON.stringify(events.feedback.filter(([, line]) => !/等待|入镜/.test(line))));
    if (['side','mirror','second','dark','portrait','partial','dropped'].includes(name) && goal === 50 && count !== 5) {
      console.log('POSE DEBUG', JSON.stringify(await page.evaluate(() => window.poseDebug.filter((_, i) => i % 2 === 0))));
    }
    return { count, events };
  };

  const pack = await page.evaluate(async () => {
    const [index, bytes] = await Promise.all([fetch('/audio/zh.json').then(r=>r.json()), fetch('/audio/zh-1.mp3').then(r=>r.arrayBuffer())]);
    return { entries: Object.keys(index).length, bytes: bytes.byteLength };
  });
  assert.equal(pack.entries, 524, 'Mandarin counting uses the newly rendered pack');
  assert.ok(pack.bytes > 30000, 'Mandarin counting MP3 is substantial');
  const rhythmBeforeSession = await page.evaluate(() => window.coachEvents.rhythm);
  const voicesBeforeSession = await page.evaluate(() => window.coachEvents.voice);
  await seedCount(page, 47);
  const target = await playback('side', 50);
  assert.equal(target.count, 50);
  assert.deepEqual(target.events.milestones, ['goal']);
  console.log('ENGINE', await page.locator('#stage').getAttribute('data-engine'), await page.locator('#stage').getAttribute('data-model'));
  assert.match(await page.locator('#status').textContent(), /目标达成/);
  assert.equal(target.events.rhythm - rhythmBeforeSession, 1, 'one continuous music loop');
  assert.equal(await page.evaluate(() => window.coachEvents.looping), 0, 'music stops with the set');
  assert.ok(target.events.voice - voicesBeforeSession >= 5, 'three numbered clips plus final and completion cues');
  assert.ok(target.events.gains.some((gain) => Math.abs(gain - .35 * .62 * .28) < .001), 'music ducks under speech');
  const endRhythm = await page.evaluate(() => window.coachEvents.rhythm);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await page.evaluate(() => window.coachEvents.rhythm), endRhythm);
  assert.equal(await page.locator('#progress').getAttribute('value'), '50');

  await returnToSetup();
  await page.locator('#music').uncheck();
  const standard = await playback('side', 50);
  assert.equal(standard.count, 5);
  assert.equal(await page.locator('#totalReps').textContent(), '5');
  assert.equal(await page.locator('#percent').textContent(), '10%');
  assert.equal(await page.locator('#trend').isVisible(), true);
  assert.ok(Number(await page.locator('#average').textContent()) > 0);
  assert.equal(await page.locator('#again').textContent(), '再练一组');
  const observedReps = standard.events.feedback.filter(([, label]) => label === '已计数。').map(([time]) => time);
  assert.equal(observedReps.length, 5);
  for (const [i, time] of observedReps.entries()) {
    assert.ok(Math.abs(time - [1.9, 3.45, 5.05, 6.6, 8.22][i]) < .45, 'rep matches the annotated reference window');
  }
  assert.deepEqual(standard.events.milestones, ['first']);
  assert.equal((await playback('dropped', 50)).count, 5);
  assert.equal((await playback('mirror', 50)).count, 5);
  assert.equal((await playback('second', 50)).count, 5);
  assert.equal((await playback('dark', 50)).count, 5);
  assert.equal((await playback('portrait', 50)).count, 5);
  const partial = await playback('partial', 50);
  assert.equal(partial.count, 5);
  assert.ok(partial.events.feedback.some(([, line]) => /局部取景仍可计数/.test(line)), 'crop actually exercises partial framing');
  const insufficient = await playback('insufficient', 50);
  assert.equal(insufficient.count, 0);
  const guide = await voiceGuide(page);
  for (const key of ['body','shoulder','hip','torso','wrist','angle','ready','fast','slow','signal','retry']) {
    assert.ok(guide[key]?.[1] > .15, 'missing coach guidance ' + key);
  }
  assert.ok(!['hip', 'body', 'torso', 'shoulder', 'wrist'].some(key => insufficient.events.clips.includes(guide[key][0])),
    'recordings do not instruct the viewer to move');
  const front = await playback('front', 50);
  assert.ok(!front.events.clips.includes(guide.angle[0]), 'recorded camera angle is reported visually');
  assert.deepEqual(front.events.milestones, [], 'no celebration for invalid movement');
  assert.ok(standard.events.clips.includes(guide.eggFirst[0]), 'the first rep has a new spoken reward');
  assert.equal(front.count, 0);
  assert.ok(front.events.feedback.some(([, line]) => line === '录像为正面视角，请改用侧面录像。'));
  assert.ok(!front.events.feedback.some(([, line]) => /把髋部|前摆/.test(line)),
    'a front-facing clip gets camera guidance without a technical form judgment');
  assert.equal((await playback('incomplete', 50)).count, 0);
  assert.equal(await page.evaluate(() => window.coachEvents.rhythm), endRhythm);

  await returnToSetup();
  await seedCount(page, 48);
  await page.locator('#camera').click();
  await page.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent), null, { timeout: 25000 });
  assert.equal(await page.locator('#count').textContent(), '50');
  assert.equal(await page.evaluate(() => document.querySelector('video').srcObject), null);
  await page.locator('#back').click();
  assert.equal(await page.locator('#count').textContent(), '0');
  const ux = await browser.newPage({ viewport:{width:390,height:844}, permissions:['camera'] });
  await ux.route('**/vision.mjs', (route) => route.fulfill({ contentType:'text/javascript', body: `
    export const bounded = (p) => p;
    export const startPoseEngine = async () => {
      await new Promise(r=>setTimeout(r,3500));
      return {sample:()=>undefined,close(){}};
    };`
  }));
  await ux.goto('http://127.0.0.1:' + server.address().port);
  assert.equal(await ux.locator('#videoFile, a[href*=quest]').count(), 0, 'live training only');
  await ux.locator('#camera').click();
  await ux.locator('#stage.active').waitFor();
  const layers = await ux.locator('#feed, #overlay').evaluateAll(nodes => nodes.map(node => {
    const { objectFit, objectPosition } = getComputedStyle(node);
    const { x, y, width, height } = node.getBoundingClientRect();
    return { objectFit, objectPosition, x, y, width, height };
  }));
  assert.deepEqual(layers, [0, 1].map(() => ({
    objectFit: 'cover', objectPosition: '50% 50%', x: 0, y: 0, width: 390, height: 844
  })), 'phone camera and pose overlay fill the same viewport without letterboxing');
  assert.equal(await ux.locator('#setup').isVisible(), false);
  const stage = await ux.locator('#stage').boundingBox();
  assert.deepEqual(stage, { x:0, y:0, width:390, height:844 });
  assert.equal(await ux.locator('#stop').isVisible(), true);
  assert.equal(await ux.locator('#tracking').textContent(), '准备中');
  assert.equal(await ux.locator('#trackingBadge .icon-scan').isVisible(), true);
  assert.equal(await ux.locator('#sourceIcon .icon-camera').isVisible(), true);
  assert.equal(await ux.locator('#status').getAttribute('data-kind'), 'quiet');
  assert.equal(await ux.getByRole('button', {name:'停止训练'}).textContent().then(text => text.trim()), '');
  assert.ok((await ux.locator('#stop').boundingBox()).width >= 44);
  assert.equal(await ux.locator('#sessionMusic .music-slash').isVisible(), false);
  await ux.getByRole('button', {name:'训练音乐'}).click();
  assert.equal(await ux.locator('#sessionMusic').getAttribute('aria-pressed'), 'false');
  assert.equal(await ux.locator('#sessionMusic .music-slash').isVisible(), true);
  await ux.locator('#stop').click();
  assert.equal(await ux.evaluate(() => document.querySelector('video').srcObject), null);
  assert.equal(await ux.locator('#back').isVisible(), true);
  await ux.locator('#back').click();
  assert.equal(await ux.locator('#training').isVisible(), false);
  assert.equal(await ux.locator('#camera').isVisible(), true);
  assert.equal(await ux.locator('#music').isChecked(), false);
  await ux.reload();
  assert.equal(await ux.locator('#music').isChecked(), false);
  console.log('PASS: setup switches to a viewport-sized camera and returns safely to setup');
  await ux.close();

  const slowReplay = await browser.newPage();
  const delayedVision = await readFile('dist/vision.mjs', 'utf8');
  await slowReplay.route('**/vision.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: delayedVision.replace('export async function startPoseEngine(', 'async function realStartPoseEngine(') + `
      export async function startPoseEngine(options) {
        const engine = await realStartPoseEngine(options);
        return {...engine, async sample(frame, time) {
          const feed = document.querySelector('#feed');
          const stall = !window.stalled && feed.currentTime > 2.88;
          const before = feed.currentTime;
          const [landmarks] = await Promise.all([engine.sample(frame, time), new Promise(r => setTimeout(r, stall ? 1100 : 185))]);
          if (stall) {
            window.stalled = true;
            window.skippedSeconds = feed.currentTime - before;
          }
          return landmarks;
        }};
      }
    `
  }));
  await slowReplay.goto('http://127.0.0.1:' + server.address().port + '/?replay');
  await slowReplay.locator('#sound').selectOption('off');
  await slowReplay.locator('#videoFile').setInputFiles('/tmp/swing-side.mp4');
  await slowReplay.waitForFunction(() => document.querySelector('#feed').playbackRate <= .5, null, {timeout:25000});
  await slowReplay.waitForFunction(() => /录像结束/.test(document.querySelector('#status').textContent), null, {timeout:50000});
  assert.equal(await slowReplay.locator('#count').textContent(), '5', 'slower inference still counts all reference swings');
  assert.ok(await slowReplay.evaluate(() => window.stalled && window.skippedSeconds < .25),
    'hold the decoder through a one-off worker stall');
  console.log('PASS: slow inference and a stalled worker preserve all reference swings');
  await slowReplay.close();

  const recovery = await browser.newPage({ viewport:{width:390,height:844}, permissions:['camera'] });
  const vision = await readFile('dist/vision.mjs', 'utf8');
  await recovery.route('**/vision.mjs', (route) => route.fulfill({ contentType:'text/javascript', body:
    vision.replace('export async function startPoseEngine(', 'async function realStartPoseEngine(') + `
    export async function startPoseEngine(options) {
      const engine = await realStartPoseEngine(options);
      if (options?.compatibility) return engine;
      if (!engine.background) throw Error('Test requires a worker');
      return {...engine, sample: async () => undefined};
    }`
  }));
  await recovery.goto('http://127.0.0.1:' + server.address().port);
  await seedCount(recovery, 49);
  await recovery.locator('#camera').click();
  await recovery.waitForFunction(() => document.querySelector('#stage').dataset.engine === 'compatibility',
    null, {timeout:35000});
  assert.equal(await recovery.locator('#stage').getAttribute('data-model'), 'lite');
  await recovery.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent),
    null, {timeout:25000});
  assert.equal(await recovery.locator('#count').textContent(), '50');
  console.log('PASS: live camera with silent empty worker results switches to compatibility and counts');
  await recovery.close();

  const wechat = await browser.newPage({
    viewport:{width:390,height:844}, permissions:['camera'],
    userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/132.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.55'
  });
  const attempts = [];
  await wechat.route('**/pose-worker.js', (route) => {
    attempts.push(route.request().url());
    return route.abort();
  });
  await wechat.goto('http://127.0.0.1:' + server.address().port);
  await seedCount(wechat, 48);
  await wechat.locator('#camera').click();
  await wechat.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent),
    null, {timeout:35000});
  assert.equal(await wechat.locator('#stage').getAttribute('data-engine'), 'compatibility');
  assert.equal(await wechat.locator('#stage').getAttribute('data-model'), 'full');
  assert.equal(await wechat.locator('#count').textContent(), '50');
  assert.deepEqual(attempts, []);
  console.log('PASS: WeChat user-agent path sends canvas frames directly to Full and counts two swings');
  await wechat.close();

  const phoneBrowser = await chromium.launch({ channel:'chromium', args:[
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-video-capture=/tmp/swing-phone.y4m'
  ]});
  try {
    for (const userAgent of [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/132.0.0.0 Mobile Safari/537.36'
    ]) {
      const phone = await phoneBrowser.newPage({viewport:{width:390,height:844},isMobile:true,permissions:['camera'],userAgent});
      await phone.addInitScript(() => {
        const nativeGet = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (constraints) => {
          window.captureConstraints = constraints;
          return nativeGet(constraints);
        };
        const videoClock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
        Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
          configurable: true, get() { return this.id === 'feed' && this.srcObject ? 0 : videoClock.get.call(this); },
          set: videoClock.set
        });
        HTMLVideoElement.prototype.requestVideoFrameCallback = () => { throw Error('Phone path must not use video frame callbacks'); };
      });
      await phone.goto('http://127.0.0.1:' + server.address().port);
      await seedCount(phone, 48);
      await phone.locator('#camera').click();
      await phone.waitForFunction(() => {
        const video = document.querySelector('#feed');
        return video.videoHeight > video.videoWidth;
      }, null, {timeout:15000});
      assert.equal(await phone.evaluate(() => 'width' in window.captureConstraints.video || 'height' in window.captureConstraints.video), false);
      await phone.waitForFunction(() => /目标达成/.test(document.querySelector('#status').textContent),null,{timeout:35000});
      assert.equal(await phone.locator('#count').textContent(), '50');
      assert.equal(await phone.locator('#stage').getAttribute('data-engine'), 'compatibility');
      assert.equal(await phone.locator('#feed').evaluate(video => video.currentTime), 0);
      console.log('PASS: portrait camera with frozen video timestamp', userAgent.includes('iPhone') ? 'iPhone' : 'Android Chrome');
      await phone.close();
    }
  } finally {
    await phoneBrowser.close();
  }
  for (const language of ['zh', 'en']) {
    assert.equal(await page.evaluate(async (language) => {
      const { TrainingAudio } = await import('/sound.mjs');
      const audio = new TrainingAudio(() => {});
      await audio.unlock(language);
      let voiced = true;
      for (const number of ['51', '99', '101', '110', '160', '199', '250', '499', '500']) {
        audio.cancelVoice(); // Independent coverage probes, not a live session.
        await audio.loadingFor([number], language);
        voiced &&= audio.announce([number], language, 'goal') && Boolean(audio.finished);
      }
      audio.cancelVoice();
      await audio.context.close();
      return voiced;
    }, language), true, language + ' speech covers counts over 50');
  }

  const queued = await page.evaluate(async () => {
    const [{ TrainingAudio }, { CountVoice }] = await Promise.all([
      import('/sound.mjs'), import('/count-voice.mjs')
    ]);
    const audio = new TrainingAudio(() => {});
    await audio.unlock('zh');
    const offset = key => audio.clip('zh', key).timing[0];
    await audio.loadingFor(['101', '500'], 'zh');
    const counts = new CountVoice(audio);
    const events = window.coachEvents.clips;
    const first = events.length;
    const timings = [];
    const makeSource = audio.context.createBufferSource.bind(audio.context);
    audio.context.createBufferSource = () => {
      const source = makeSource();
      const start = source.start.bind(source);
      const stop = source.stop.bind(source);
      const record = { stopped: false };
      timings.push(record);
      source.start = (at, offset, length) => {
        record.expectedEnd = at + length;
        start(at, offset, length);
      };
      source.stop = () => { record.stopped = true; stop(); };
      source.addEventListener('ended', () => { record.end = audio.context.currentTime; });
      return source;
    };
    counts.announce(['101'], 'zh');
    const firstEnd = audio.voiceUntil;
    for (const count of ['102', '103', '104']) counts.announce([count], 'zh');
    const firstWasProtected = audio.voiceUntil === firstEnd;
    const wait = async (condition) => {
      const until = performance.now() + 6000;
      while (!condition() && performance.now() < until) await new Promise(r => setTimeout(r, 25));
      if (!condition()) throw new Error('Queued voice never started');
    };
    await wait(() => events.length === first + 2);
    counts.announce(['105'], 'zh');
    counts.announce(['500', 'done'], 'zh', 'goal');
    await wait(() => events.length === first + 4);
    await wait(() => timings.every(record => record.end !== undefined));
    counts.clear();
    audio.cancelVoice();
    await audio.context.close();
    return {
      timings, firstWasProtected, actual: events.slice(first),
      expected: [offset('101'), offset('104'), offset('500'), offset('done')]
    };
  });
  assert.equal(queued.firstWasProtected, true);
  assert.equal(queued.timings.length, 4);
  for (const clip of queued.timings) {
    assert.ok(!clip.stopped && clip.end >= clip.expectedEnd - .02, 'each speech source ends naturally');
  }
  assert.deepEqual(queued.actual, queued.expected);
  console.log('PASS: rapid three-digit counts finish intact, coalesce and announce completion');

  await seedCount(page, 498);
  const maximum = await playback('side', 500);
  assert.equal(maximum.count, 500);
  assert.equal(await page.locator('#progress').getAttribute('max'), '500');
  assert.equal(await page.locator('#progress').getAttribute('value'), '500');
  assert.match(await page.locator('#status').textContent(), /目标达成/);
  assert.ok(maximum.events.clips.includes(guide['500'][0]), '500 is spoken at the goal');
  console.log('PASS: 50–500 staged integer sliders, upper-bound workout and bilingual counting above 50');
  await verifyCameraPause(browser, 'http://127.0.0.1:' + server.address().port);
  await verifyAccounts(browser, 'http://127.0.0.1:' + server.address().port);
  await verifyWorkoutRecovery(browser, 'http://127.0.0.1:' + server.address().port);
  console.log('PASS: real video/model, camera, speech packs, rhythm, targets, progress and camera release');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
