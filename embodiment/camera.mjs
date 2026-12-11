import { startPoseEngine, bounded } from '../vision.mjs';

export class LocalCamera {
  constructor(video,onSample,onStatus) {
    this.video = video;
    this.video.muted = true;
    this.video.playsInline = true;
    this.onSample = onSample;
    this.onStatus = onStatus;
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d',{alpha:false});
    this.serial = 0;
    this.lastMediaTime = -1;
    this.probe = document.createElement('canvas');
    this.probe.width = 24;
    this.probe.height = 16;
    this.probeContext = this.probe.getContext('2d',{alpha:false,willReadFrequently:true});
  }

  async start() {
    this.stop();
    const serial = this.serial;
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    this.usePixelClock = apple;
    this.onStatus('request');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera requires a secure browser context');
    const request = navigator.mediaDevices.getUserMedia({
      audio:false, video:{ facingMode:'user',width:{ideal:640},height:{ideal:480},frameRate:{ideal:30,max:30} }
    });
    let stream;
    try { stream = await bounded(request,19000,'Camera permission timed out'); }
    catch (error) {
      void request.then(late=>late.getTracks().forEach(track=>track.stop()),()=>{});
      throw error;
    }
    if (serial !== this.serial) {
      stream.getTracks().forEach(track=>track.stop());
      return;
    }
    this.stream = stream;
    this.video.srcObject = stream;
    for (const track of stream.getVideoTracks()) track.onended = () => {
      if (serial === this.serial) {
        this.stop();
        this.onStatus('ended');
      }
    };
    await bounded(this.video.play(),7000,'Camera frames unavailable');
    if (serial !== this.serial) return;
    this.onStatus('loading');
    const engine = await startPoseEngine({compatibility:apple,quality:'lite'});
    if (serial !== this.serial) { engine.close(); return; }
    this.engine = engine;
    this.onStatus('live');
    void this.sample(serial);
  }

  imageChanged(video) {
    if (!this.probeContext) return false;
    this.probeContext.drawImage(video,0,0,24,16);
    const bytes=this.probeContext.getImageData(0,0,24,16).data;
    let fingerprint=2166136261;
    for(let i=0;i<bytes.length;i+=4){
      fingerprint=Math.imul(fingerprint^(bytes[i]<<16|bytes[i+1]<<8|bytes[i+2]),16777619);
    }
    const changed=fingerprint!==this.lastFingerprint;
    this.lastFingerprint=fingerprint;
    return changed;
  }

  async sample(serial) {
    if (serial !== this.serial) return;
    const start = performance.now();
    const v = this.video;
    if (v.readyState >= 2 && v.videoWidth && !v.paused) {
      const ticking=v.currentTime!==this.lastMediaTime;
      this.lastMediaTime=v.currentTime;
      // Some iOS camera streams keep currentTime frozen while decoded images continue arriving.
      // Verify image changes instead of reusing an old observation or a suspended frame callback.
      let changed=false;
      try { changed=this.imageChanged(v); } catch { /* an unreadable surface supplies no frame */ }
      if (this.usePixelClock ? !changed : !ticking&&!changed) {
        this.timer=setTimeout(()=>void this.sample(serial),33);
        return;
      }
      const ratio = Math.min(1,512/Math.max(v.videoWidth,v.videoHeight));
      const width = Math.round(v.videoWidth*ratio);
      const height = Math.round(v.videoHeight*ratio);
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width=width;
        this.canvas.height=height;
      }
      try {
        this.context.drawImage(v,0,0,width,height);
        const raw = await bounded(Promise.resolve(this.engine.sample(this.canvas,start)),900,'Pose inference stalled');
        if (serial !== this.serial) return;
        this.onSample(raw,width,height,start,performance.now());
      } catch {
        if (serial !== this.serial) return;
        this.stop();
        this.onStatus('ended');
        return;
      }
    }
    this.timer = setTimeout(()=>void this.sample(serial),Math.max(8,33-(performance.now()-start)));
  }

  stop() {
    this.serial++;
    clearTimeout(this.timer);
    this.lastMediaTime = -1;
    this.lastFingerprint=undefined;
    this.stream?.getTracks().forEach(track=>{ track.onended=null; track.stop(); });
    this.stream = null;
    this.video.pause();
    this.video.srcObject = null;
    this.engine?.close();
    this.engine = null;
  }
}
