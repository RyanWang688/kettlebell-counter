const motifs={
  intro:[48,55,60,62,65,62,60,55],
  combat:[48,48,55,60,53,48,55,62],
  boss:[43,50,43,58,45,52,45,60],
  rest:[53,60,64,67,60,64,65,72],
  victory:[53,57,60,65,62,65,69,72]
};
export class Soundscape {
  music=true;
  voice=true;
  lastAt=new Map();
  speechPriority=0;
  speechToken=0;
  sequence=0;

  async unlock() {
    const Context=window.AudioContext||window.webkitAudioContext;
    if(!Context)return;
    this.context??=new Context();
    if(this.context.state==='suspended') await this.context.resume().catch(()=>{});
  }

  note(midi,offset,length,gain,type='sine',end=midi) {
    if(!this.context||this.context.state!=='running')return;
    const at=this.context.currentTime+offset;
    const tone=this.context.createOscillator(), volume=this.context.createGain();
    tone.type=type;
    tone.frequency.setValueAtTime(440*2**((midi-69)/12),at);
    tone.frequency.exponentialRampToValueAtTime(440*2**((end-69)/12),at+length);
    volume.gain.setValueAtTime(.0001,at);
    volume.gain.exponentialRampToValueAtTime(gain,at+.022);
    volume.gain.exponentialRampToValueAtTime(.0001,at+length);
    tone.connect(volume).connect(this.context.destination);
    tone.start(at);
    tone.stop(at+length+.015);
  }

  theme(name) {
    if(name===this.name&&this.musicTimer)return;
    clearInterval(this.musicTimer);
    this.musicTimer=null;
    this.name=name;
    this.sequence=0;
    if(!this.music||!this.context)return;
    const pattern=motifs[name]||motifs.intro;
    const tick=()=>{
      const step=this.sequence++;
      const midi=pattern[step%pattern.length];
      const duck=this.speechPriority?.37:1;
      this.note(midi,.005,.54,.040*duck,'triangle');
      if(step%2===0)this.note(midi-12,.01,.68,.038*duck);
      if(step%4===2&&['combat','boss'].includes(name))this.note(30,.008,.13,.055*duck,'sine',22);
    };
    tick();
    this.musicTimer=setInterval(tick,name==='boss'?360:name==='combat'?440:560);
  }

  skill(move,victory=false) {
    if(victory) {
      [60,64,67,72].forEach((midi,i)=>this.note(midi,i*.13,.42,.075,'triangle'));
      return;
    }
    const note=move==='swing'?56:move==='squat'?42:46;
    this.note(note,0,.27,.081,'triangle',note-11);
    this.note(note+19,.065,.33,.043,'sine');
    this.note(35,.13,.23,.083,'sine',23);
  }

  cancelVoice() {
    this.speechToken++;
    window.speechSynthesis?.cancel();
    clearTimeout(this.speechTimer);
    this.speechPriority=0;
  }

  speak(key,text,priority=2,cooldown=3800) {
    const synthesis=window.speechSynthesis;
    if(!this.voice||!synthesis||typeof SpeechSynthesisUtterance!=='function')return;
    const now=performance.now();
    if((now-(this.lastAt.get(key)??-Infinity)<cooldown)||this.speechPriority>priority)return;
    if(this.speechPriority===priority&&priority<4)return;
    this.lastAt.set(key,now);
    this.cancelVoice();
    const token=this.speechToken;
    this.speechPriority=priority;
    const line=new SpeechSynthesisUtterance(text);
    line.lang='zh-CN';
    line.rate=1.03;
    line.pitch=1.12;
    const voices=synthesis.getVoices();
    line.voice=voices.find(item=>item.localService&&/^zh[-_]CN$/i.test(item.lang))??null;
    const done=()=>{
      if(token===this.speechToken) {
        this.speechPriority=0;
        clearTimeout(this.speechTimer);
        this.speechTimer=null;
      }
    };
    line.onend=done;
    line.onerror=done;
    this.speechTimer=setTimeout(()=>{if(token===this.speechToken)this.cancelVoice();},7800);
    synthesis.speak(line);
  }

  stop() {
    this.cancelVoice();
    clearInterval(this.musicTimer);
    this.musicTimer=null;
  }
}
