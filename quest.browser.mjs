// Local Chromium regression checks. Run with node quest.browser.mjs after installing Playwright.
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({channel: process.env.QUEST_BROWSER || undefined});
try {
  const page = await browser.newPage({viewport:{width:320,height:640}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Exercise the real DOM and camera lifecycle, with no camera permission or network access.
  await page.route('**/*', async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === 'vision.mjs') return route.fulfill({contentType:'text/javascript',body:`
      export const bounded = p => p;
      export async function startPoseEngine() {
        if (window.deferModel) await new Promise(resolve => window.resolveModel = resolve);
        return {sample(){}, close(){window.closedModels++}};
      }`});
    if (name === 'tracking.mjs') return route.fulfill({contentType:'text/javascript',body:
      'export class PoseTracker { sample(){return {pose:{sideways:true}}} }'});
    if (name === 'quest-motion.mjs') return route.fulfill({contentType:'text/javascript',body:`
      export function classifyLift(){ return 'top'; }
      export class LiftCycle { reset(){} sample(){ if (window.moves>0){window.moves--; return true} return false } }`});
    if (!['quest.mjs','quest.html','quest.css','coach.mjs'].includes(name)) return route.abort();
    await route.fulfill({path:fileURLToPath(new URL(name,import.meta.url)),
      contentType:name.endsWith('.mjs')?'text/javascript':undefined});
  });
  await page.addInitScript(() => {
    window.closedModels = 0;
    window.requests = [];
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      const canvas = document.createElement('canvas');
      const stream = canvas.captureStream(10);
      const tick = setInterval(() => {
        canvas.getContext('2d').fillRect(0,0,10,10);
        if (!stream.active) clearInterval(tick);
      }, 50);
      window.requests.push({stream, grant:()=>resolve(stream)});
      if (!window.deferPermission) resolve(stream);
    });
  });
  await page.goto('http://localhost/quest.html');
  const click = id => page.locator('#'+id).click();
  const read = id => page.locator('#'+id).textContent();
  const waitText = (id, value) => page.waitForFunction(([id, value]) => document.getElementById(id).textContent===value,[id,value]);
  for (const [width,height] of [[320,640],[390,844],[844,390],[1280,800]]) {
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>window.deferPermission=true);
  await click('camera');
  await waitText('stopCamera','取消启动');
  await click('stopCamera');
  await page.evaluate(()=>{window.deferPermission=false; window.deferModel=true;});
  await click('camera');
  await page.waitForFunction(()=>window.resolveModel);
  await waitText('stopCamera','关闭相机');
  await page.evaluate(()=>window.requests[0].grant());
  await page.waitForFunction(()=>!window.requests[0].stream.active);
  await click('stopCamera');
  assert.equal(await page.evaluate(()=>window.requests[1].stream.active),false);
  await page.evaluate(()=>{window.deferModel=false; window.moves=2;});
  await click('camera');
  await waitText('score','2');
  await page.evaluate(()=>window.resolveModel());
  await page.waitForFunction(()=>window.closedModels===1);
  assert.ok(await page.evaluate(()=>window.requests[2].stream.active));
  await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  assert.ok(await page.isVisible('#camera'));
  assert.equal(await page.evaluate(()=>window.requests[2].stream.active), false);
  await click('demo');
  await click('manual');
  assert.equal(await read('score'),'1');
  assert.match(await read('points'),/0 \/ 3/);
  await click('exitDemo');
  assert.equal(await read('score'),'2');
  await page.evaluate(()=>window.moves=1);
  await click('camera');
  await waitText('points','✦ 1 / 3');
  await click('next');
  await waitText('exercise','杯式深蹲');
  await page.evaluate(()=>window.requests.at(-1).stream.getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await page.waitForSelector('#camera');
  assert.equal(await page.evaluate(()=>document.querySelector('video').srcObject),null);
  await click('demo');
  for (const reps of [3,3,5]) {
    for(let i=0;i<reps;i++) await click('manual');
    await click('next');
  }
  assert.equal(await read('exercise'),'远征完成！');
  assert.match(await read('points'),/3 \/ 3/);
  await click('restart');
  assert.equal(await read('exercise'),'杯式深蹲');
  assert.match(await read('points'),/1 \/ 3/);
  assert.deepEqual(errors,[]);
  console.log('PASS Quest: layout, cancel, late grants, model disposal, pagehide, progress isolation, reconnect, demo completion');
} finally {
  await browser.close();
}
