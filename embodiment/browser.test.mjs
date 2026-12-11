import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium, webkit } from 'playwright';

const root=resolve(process.env.KETTLE_WEB_ROOT||'.');
const types={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.task':'application/octet-stream','.mp4':'video/mp4','.webm':'video/webm'};
const server=createServer(async(req,res)=>{
  const path=resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!path.startsWith(root+sep)){res.writeHead(404).end();return;}
  try{
    const data=await readFile(path);
    res.writeHead(200,{'content-type':types[extname(path)]||'application/octet-stream'});
    res.end(data);
  }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({
  ...(process.env.KETTLE_CHROME ? {executablePath:process.env.KETTLE_CHROME} : {}),
  args:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']
});
const safari=process.env.KETTLE_WEBKIT ? await webkit.launch() : null;
const path=origin+'/embodiment.html?debug=1';
const metrics=page=>page.locator('#metrics').textContent();
const exercise=page=>page.locator('#action');
test.after(async()=>{
  await browser.close();
  await safari?.close();
  await new Promise(r=>server.close(r));
});
test('mobile simulation completes 3 + 3 + 4 actions, two real breaks and no real-mode save', {timeout:60000},async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(path);
    await page.getByRole('button',{name:'无相机模拟试玩'}).click();
    const rooms=[['壶铃硬拉',3],['杯式深蹲',3],['双手壶铃摆动',4]];
    for(const [index,[name,count]] of rooms.entries()) {
      await exercise(page).filter({hasText:name}).waitFor();
      assert.ok(await page.locator('#sensorVideo').evaluate(v=>!v.srcObject));
      for(let i=0;i<count;i++)await page.locator('#simAction').press('Space');
      if(index<2){
        await page.getByText('营火 · 恢复能量').waitFor();
        assert.equal(await page.getByRole('button',{name:'准备好了'}).isVisible(),false);
        await page.getByRole('button',{name:'准备好了'}).click({timeout:20000});
      }
    }
    await page.getByRole('heading',{name:'森林重获生机'}).waitFor();
    assert.equal(await page.locator('#summary dd').first().innerText(),'10');
    assert.equal(await page.evaluate(()=>localStorage.getItem('kettle-quest-progress-v1')),null);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    console.log('Mobile-emulated Chromium metrics\n'+await metrics(page));
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});
const injection=String.raw`
export const bounded=(p)=>p;
export const startPoseEngine=async()=>({close(){},sample(canvas){
  const poses={
    stand:[[.45,.25],[.50,.34],[.45,.46],[.45,.65],[.45,.85]],
    lift:[[.56,.38],[.53,.61],[.38,.47],[.48,.64],[.45,.83]],
    squat:[[.48,.43],[.52,.50],[.43,.60],[.59,.61],[.57,.86]]
  };
  const raw=Array(33).fill(null);
  const name=window.fixture||'stand';
  const positions=poses[name];
  if(window.fixtureSamples?.name!==name)window.fixtureSamples={name,first:performance.now(),duration:0,count:0};
  window.fixtureSamples.duration=performance.now()-window.fixtureSamples.first;
  window.fixtureSamples.count++;
  if(positions) [11,15,23,25,27].forEach((id,i)=>{
    const [x,y]=positions[i];
    raw[id]={x:.5+(x-.5)*canvas.height/canvas.width,y,z:0,visibility:.94};
  });
  return raw;
}});`;
for(const [name,engine] of [['Chromium',browser],['WebKit',safari]])test(name+' hidden camera works with a frozen media clock and detects a real media freeze', {timeout:45000,skip:!engine},async()=>{
  const page=await engine.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.route('**/vision.mjs',r=>r.fulfill({status:200,contentType:'text/javascript',body:injection}));
    await page.goto(path);
    await page.evaluate((useClip)=>{
      const clock=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{
        configurable:true,get(){return this.id==='sensorVideo'&&this.srcObject?0:clock.get.call(this);},set:clock.set
      });
      window.actualCameraTime=()=>clock.get.call(document.getElementById('sensorVideo'));
      HTMLVideoElement.prototype.requestVideoFrameCallback=()=>{throw Error('This test disables video-frame callbacks');};
      window.fixtureInstalled=false;
      const getUserMedia=async()=>{
        window.fixtureCalled=true;
        try{
          let source=null;
          if(useClip){
            source=document.createElement('video');
            source.muted=true;
            source.playsInline=true;
            source.loop=true;
            source.src=URL.createObjectURL(await fetch('/webkit-fixture.webm').then(r=>r.blob()));
            await source.play();
          }
          const canvas=document.createElement('canvas');
          canvas.width=640;
          canvas.height=480;
          const ctx=canvas.getContext('2d');
          let n=0;
          const stream=canvas.captureStream(24);
          const track=stream.getVideoTracks()[0];
          window.fixtureStream=stream;
          const draw=()=>{
            if(track.readyState==='ended'){source?.pause();return;}
            if(source)ctx.drawImage(source,0,0,640,480);
            else {
              ctx.fillStyle='#556644';
              ctx.fillRect(0,0,640,480);
              ctx.fillStyle='#c6af66';
              ctx.fillRect((n++*13)%610,30,30,420);
            }
            requestAnimationFrame(draw);
          };
          draw();
          return stream;
        } catch(error) {
          window.fixtureError=error.message;
          throw error;
        }
      };
      Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia}});
      window.fixtureInstalled=navigator.mediaDevices.getUserMedia===getUserMedia;
    },name==='WebKit');
    assert.equal(await page.evaluate(()=>window.fixtureInstalled),true);
    await page.getByRole('button',{name:'进入森林'}).click();
    try{await exercise(page).filter({hasText:'壶铃硬拉'}).waitFor({timeout:16000});}
    catch(error){
      console.log(name+' camera startup diagnostics',await page.evaluate(()=>{
        const v=document.getElementById('sensorVideo');
        return {state:document.getElementById('game').dataset.state,sensor:document.getElementById('sensor').textContent,
          message:document.getElementById('panelText').textContent,paused:v.paused,ready:v.readyState,width:v.videoWidth,
          hasStream:Boolean(v.srcObject),track:window.fixtureStream?.getVideoTracks()[0]?.readyState,fixtureError:window.fixtureError,fixtureCalled:window.fixtureCalled};
      }));
      console.log('Page errors',errors);
      throw error;
    }
    const video=page.locator('#sensorVideo');
    const time=await page.evaluate(()=>window.actualCameraTime());
    assert.equal(await video.evaluate(v=>v.currentTime),0);
    assert.ok(await video.evaluate(v=>!v.classList.contains('preview') &&
      Number(getComputedStyle(v).zIndex)<Number(getComputedStyle(v.parentElement,'::before').zIndex)));
    if(name==='Chromium')await page.waitForFunction(t=>window.actualCameraTime()>t+.15,time);
    const observe=async(label)=>{
      await page.evaluate(value=>{window.fixture=value;window.fixtureSamples=null;},label);
      await page.waitForFunction(value=>window.fixtureSamples?.name===value&&
        window.fixtureSamples.count>=4&&window.fixtureSamples.duration>=255,label,{timeout:7000});
    };
    await observe('stand');
    await observe('lift');
    assert.equal(await page.locator('#feedback').isVisible(),false,'charge earns no damage before the return');
    await observe('stand');
    await page.waitForFunction(()=>document.querySelector('#feedback').textContent==='−34',null,{timeout:7000});
    const hp=await page.locator('.health').getAttribute('aria-label');
    assert.equal(hp,'62 / 96');
    await observe('lift');
    await video.evaluate(v=>v.pause());
    await page.getByText('先停止动作。请调整站位，重新侧身站稳。').waitFor();
    assert.equal(await page.locator('.health').getAttribute('aria-label'),hp);
    await page.getByRole('button',{name:'安全停止'}).click();
    assert.equal(await video.evaluate(v=>v.srcObject),null);
    assert.equal(await page.evaluate(()=>window.fixtureStream.getVideoTracks()[0].readyState),'ended');
    console.log(name+' injected landmarks and hidden MediaStream metrics\n'+await metrics(page));
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});
test('Canvas fallback shares the simulation controls in phone landscape', {timeout:20000},async()=>{
  const page=await browser.newPage({viewport:{width:780,height:390},isMobile:true,hasTouch:true});
  try{
    await page.addInitScript(()=>{
      const context=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...options){
        if(type==='webgl')return null;
        return context.call(this,type,...options);
      };
    });
    await page.goto(path);
    await page.locator('#world2d').waitFor();
    await page.getByRole('button',{name:'无相机模拟试玩'}).click();
    await page.locator('#simAction').press('Space');
    assert.equal(await page.locator('.health').getAttribute('aria-label'),'62 / 96');
    assert.equal(await page.locator('#world').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),780);
  }finally{await page.close();}
});
test('optional reference clip exercises actual MediaPipe through an invisible camera stream',
  {timeout:65000,skip:!process.env.KETTLE_REFERENCE_VIDEO},async()=>{
  const page=await browser.newPage({viewport:{width:960,height:610}});
  try{
    await page.goto(path);
    const outcome=await page.evaluate(async()=>{
      const [{LocalCamera},{MotionEngine},{Guardian,Safety}]=await Promise.all([
        import('/embodiment/camera.mjs'),import('/embodiment/motion.mjs'),import('/embodiment/safety.mjs')
      ]);
      const clip=document.createElement('video');
      clip.src='/validation-swing.mp4';
      clip.muted=true;
      clip.loop=true;
      clip.playsInline=true;
      clip.style.cssText='position:fixed;width:2px;height:2px;opacity:0;';
      document.body.append(clip);
      await clip.play();
      const stream=clip.captureStream();
      navigator.mediaDevices.getUserMedia=async()=>stream;
      const sampleMs=[],fingerprints=new Set(),phases=new Set(),h={count:0,samples:0};
      const guardian=new Guardian();
      guardian.calibrate();
      const motion=new MotionEngine();
      const video=document.querySelector('#sensorVideo');
      const camera=new LocalCamera(video,(raw,w,height,captured,completed)=>{
        h.samples++;
        sampleMs.push(completed-captured);
        fingerprints.add(video.currentTime.toFixed(3));
        const sample=motion.read(raw,w,height,captured,'swing');
        const state=guardian.observe(sample,completed);
        phases.add(sample.kind);
        const event=motion.confirm(sample,state);
        if(event?.validity&&guardian.admits(event,completed))h.count++;
      },status=>{h.status=status;});
      try{
        await camera.start();
        const wait=13500;
        await new Promise(r=>setTimeout(r,wait));
        const mode=camera.engine?.background?'worker':'compatibility';
        const ms=[...sampleMs].sort((a,b)=>a-b);
        return {...h,uniqueFrames:fingerprints.size,mode,covered:!video.classList.contains('preview') && Number(getComputedStyle(video).zIndex)<Number(getComputedStyle(video.parentElement,'::before').zIndex),
          samplesPerSecond:Number((h.samples*1000/wait).toFixed(1)),
          p95:Math.round(ms[Math.ceil(ms.length*.95)-1]),phases:[...phases]};
      }finally{camera.stop();clip.pause();clip.remove();}
    });
    console.log('Actual MediaPipe, one looping public side-view swing clip\n'+JSON.stringify(outcome));
    assert.equal(outcome.covered,true);
    assert.ok(outcome.uniqueFrames>20);
    assert.ok(outcome.count>0);
  }finally{await page.close();}
});
