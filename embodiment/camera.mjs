import { startPoseEngine, bounded } from '../vision.mjs';

export class LocalCamera {
  constructor(video,onSample,onStatus) {
    this.video = video;
    this.onSample = onSample;
    this.onStatus = onStatus;
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d',{alpha:false});
    this.serial = 0;
    this.lastMediaTime = -1;
  }

  async start() {
    this.stop();
    const serial = this.serial;
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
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

  async sample(serial) {
    if (serial !== this.serial) return;
    const start = performance.now();
    const v = this.video;
    // currentTime polling also covers iOS and suspended frame callbacks on hidden presentations.
    if (v.readyState >= 2 && v.videoWidth && v.currentTime !== this.lastMediaTime) {
      this.lastMediaTime = v.currentTime;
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
    this.stream?.getTracks().forEach(track=>{ track.onended=null; track.stop(); });
    this.stream = null;
    this.video.pause();
    this.video.srcObject = null;
    this.engine?.close();
    this.engine = null;
  }
}
