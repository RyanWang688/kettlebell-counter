const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const add=(a,b)=>a.map((x,i)=>x+b[i]);
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const mul=(a,k)=>a.map(x=>x*k);
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>mul(a,1/(Math.hypot(...a)||1));
const mix=(a,b,t)=>add(a,mul(sub(b,a),t));
const rgb=(r,g,b)=>[r/255,g/255,b/255];
const sky=rgb(142,173,133);
const leaf=[rgb(33,72,51),rgb(47,89,58),rgb(62,107,63),rgb(82,121,66)];
const bark=rgb(80,66,47);
const stone=rgb(93,108,82);
const moss=rgb(101,151,83);
const armor=rgb(40,88,88);
const gold=rgb(222,169,86);
const dark=rgb(37,45,43);
const linen=rgb(232,210,162);
const hex=6, tau=Math.PI*2;
const floorY=-.07;
const qualitySettings={ultra:[2,1,52,60],high:[1.6,.84,41,60],balanced:[1.35,.67,31,45],performance:[1,.42,17,30]};

function makeProgram(gl) {
  const compile=(type,source)=>{
    const s=gl.createShader(type);
    gl.shaderSource(s,source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program=gl.createProgram();
  gl.attachShader(program,compile(gl.VERTEX_SHADER,'attribute vec4 position; attribute vec3 tint; varying vec3 color; void main(){gl_Position=position; color=tint;}'));
  gl.attachShader(program,compile(gl.FRAGMENT_SHADER,'precision mediump float; varying vec3 color; void main(){gl_FragColor=vec4(color,1.0);}'));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const buffer=gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  for (const [name,size,offset] of [['position',4,0],['tint',3,16]]) {
    const index=gl.getAttribLocation(program,name);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index,size,gl.FLOAT,false,28,offset);
  }
  gl.enable(gl.DEPTH_TEST);
}

function makeForest() {
  let seed=47819;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  const trees=[];
  for (let i=0;i<92;i++) {
    let x=(random()-.5)*43;
    const z=-2+random()*36;
    if (Math.abs(x)<3.3 && z<8) x+=x<0?-4:4;
    trees.push({x,z,height:2.4+random()*4.8,r:.6+random()*.7,tint:i%4});
  }
  trees.sort((a,b)=>Math.abs(a.x)+a.z-Math.abs(b.x)-b.z);
  const grass=Array.from({length:154},()=>{
    const x=(random()-.5)*22,z=-2+random()*26;
    return {x,z,s:.10+random()*.29,flower:random()>.79,i:Math.floor(random()*4)};
  }).filter(({x,z})=>Math.abs(x)>2.1||z>8);
  return {trees,grass};
}

function elbowPoint(anchor,target,upper,lower,plane) {
  const line=sub(target,anchor);
  const dist=clamp(Math.hypot(...line),.04,upper+lower-.02);
  const direction=unit(line);
  const projection=(dist*dist+upper*upper-lower*lower)/(2*dist);
  const offset=Math.sqrt(Math.max(0,upper*upper-projection*projection));
  const tangent=unit(sub(plane,mul(direction,dot(direction,plane))));
  return add(add(anchor,mul(direction,projection)),mul(tangent,offset));
}

export class ForestRenderer {
  forest=makeForest();
  triangles=[];
  buffer=new Float32Array(65536);
  batchSize=0;
  terrain=new Map();
  aura=0;
  effect=null;
  hp=1;
  quality='balanced';
  reduced=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  smooth={bend:0,knee:0,tilt:0,handX:.29,handY:-.43,charge:0,facing:1};
  zoom=0;
  closeView=0;
  lastAt=null;

  constructor(canvas) {
    this.canvas=canvas;
    this.fallback=canvas.cloneNode();
    this.fallback.id='world2d';
    canvas.after(this.fallback);
    try {
      this.gl=canvas.getContext('webgl',{alpha:false,antialias:true,powerPreference:'low-power'});
      if (this.gl) makeProgram(this.gl);
    } catch { this.gl=null; }
    this.useFallback=!this.gl;
    canvas.addEventListener('webglcontextlost',event=>{
      event.preventDefault();
      this.useFallback=true;
      this.syncCanvas();
    });
    this.syncCanvas();
  }

  syncCanvas() {
    this.canvas.hidden=this.useFallback;
    this.fallback.hidden=!this.useFallback;
    if (this.useFallback&&!this.context) this.context=this.fallback.getContext('2d',{alpha:false});
  }

  setQuality(mode) { if (qualitySettings[mode]) this.quality=mode; }
  hit(result,accent) { this.effect={...result,accent}; }

  configureView(time,combat) {
    const showBoss=combat?.stageIndex>0;
    const victory=combat?.state==='victory';
    const aim=showBoss?.5:0;
    this.closeView+=((combat?1:0)-this.closeView)*.068;
    this.zoom+=(aim-this.zoom)*.055;
    const impulse=this.reduced?0:.066*this.impact*Math.sin(time*29);
    this.eye=[4.45-.82*this.closeView+this.zoom*.14+impulse,2.50-.27*this.closeView+this.zoom*.18,
      -6.7+1.62*this.closeView+(victory?.25:0)];
    this.look=[-.24,1.12-this.smooth.bend*.25,2.05+this.zoom*.55];
    this.forward=unit(sub(this.look,this.eye));
    this.right=unit(cross(this.forward,[0,1,0]));
    this.up=cross(this.right,this.forward);
  }

  triangle(a,b,c,color,lit=true) {
    const AB=sub(b,a),AC=sub(c,a);
    const normal=lit?unit(cross(AB,AC)):null;
    const shade=normal ? .69+.32*Math.abs(dot(normal,[-.32,.81,-.24])):1;
    const p=[a,b,c,mul(color,shade)];
    if(this.capturing) this.capturing.push(p);
    else this.project(p);
  }

  project([a,b,c,tint]) {
    const eye=this.eye, d=this.forward, r=this.right, u=this.up;
    const az=(a[0]-eye[0])*d[0]+(a[1]-eye[1])*d[1]+(a[2]-eye[2])*d[2];
    const bz=(b[0]-eye[0])*d[0]+(b[1]-eye[1])*d[1]+(b[2]-eye[2])*d[2];
    const cz=(c[0]-eye[0])*d[0]+(c[1]-eye[1])*d[1]+(c[2]-eye[2])*d[2];
    if(Math.max(az,bz,cz)<.26 || (this.useFallback&&Math.min(az,bz,cz)<.26))return;
    const depth=(az+bz+cz)/3;
    const fog=clamp((depth-7)/26,0,.76);
    const color=mix(tint,sky,fog);
    const vertices=this.useFallback?[]:null;
    if(!this.useFallback&&this.batchSize+21>=this.buffer.length){
      const next=new Float32Array(this.buffer.length*2);
      next.set(this.buffer);
      this.buffer=next;
    }
    const write=(p,z)=>{
      const x=p[0]-eye[0],y=p[1]-eye[1],k=p[2]-eye[2];
      const cx=(x*r[0]+y*r[1]+k*r[2])*this.fx;
      const cy=(x*u[0]+y*u[1]+k*u[2])*this.fy;
      const clipZ=z*1.013-.52;
      if(vertices)vertices.push([cx,cy,clipZ,z]);
      else {
        const i=this.batchSize;
        this.buffer[i]=cx;
        this.buffer[i+1]=cy;
        this.buffer[i+2]=clipZ;
        this.buffer[i+3]=z;
        this.buffer[i+4]=color[0];
        this.buffer[i+5]=color[1];
        this.buffer[i+6]=color[2];
        this.batchSize+=7;
      }
    };
    write(a,az);write(b,bz);write(c,cz);
    if(vertices)this.triangles.push([depth,color,vertices]);
  }

  quad(a,b,c,d,color,lit=true) {
    this.triangle(a,b,c,color,lit);
    this.triangle(a,c,d,color,lit);
  }

  link(a,b,radiusA,radiusB,color,sides=hex,stretch=1) {
    const direction=unit(sub(b,a));
    const side=unit(cross(direction,Math.abs(direction[1])>.9?[1,0,0]:[0,1,0]));
    const front=unit(cross(direction,side));
    for(let i=0;i<sides;i++) {
      const edge=(k)=>add(mul(side,Math.cos(k*tau/sides)*stretch),mul(front,Math.sin(k*tau/sides)));
      const one=edge(i),two=edge(i+1);
      const A=add(a,mul(one,radiusA)),B=add(a,mul(two,radiusA));
      const C=add(b,mul(two,radiusB)),D=add(b,mul(one,radiusB));
      this.quad(A,B,C,D,color);
      if(radiusA>0)this.triangle(a,B,A,color);
      if(radiusB>0)this.triangle(b,D,C,color);
    }
  }

  gem(center,size,color,sides=6) {
    const [x,y,z]=center,[w,h,d]=size;
    for(let i=0;i<sides;i++){
      const point=k=>[x+w*Math.cos(k*tau/sides),y,z+d*Math.sin(k*tau/sides)];
      const a=point(i),b=point(i+1);
      this.triangle([x,y+h,z],a,b,color);
      this.triangle([x,y-h,z],b,a,color);
    }
  }

  ring(x,y,z,r,w,color,steps=30) {
    for(let i=0;i<steps;i++) {
      const p=(k,R)=>[x+Math.cos(k*tau/steps)*R,y,z+Math.sin(k*tau/steps)*R];
      this.quad(p(i,r),p(i+1,r),p(i+1,r+w),p(i,r+w),color,false);
    }
  }

  environment(density) {
    const horizon=rgb(77,113,80);
    this.quad([-100,floorY,-50],[100,floorY,-50],[100,floorY,88],[-100,floorY,88],horizon,false);
    for(let i=0;i<17;i++){
      const z=i*1.75-5;
      const x=.22*Math.sin(z*.59),n=.22*Math.sin((z+1.75)*.59);
      const w=1.9+Math.cos(i*1.6)*.22;
      this.quad([x-w,-.04,z],[x+w,-.04,z],[n+w,-.04,z+1.75],[n-w,-.04,z+1.75],rgb(126+i%3*4,127+i%3*2,88));
      const stoneX=x+(Math.sin(i*91.4))*1.9;
      this.gem([stoneX,.01,z+.55],[.24,.12,.20],stone,5);
    }
    for(const {x,z,height,r,tint} of this.forest.trees.slice(0,Math.floor(this.forest.trees.length*density))){
      this.link([x,-.05,z],[x+.17,height*.75,z],r*.25,r*.105,bark,5);
      for(let j=0;j<3;j++){
        const y=height*(.39+j*.17);
        const width=r*(1.65-j*.26);
        this.link([x+j*.09,y,z],[x+.23,y+height*.39,z],width,0,leaf[(tint+j)%4],5);
      }
      if(z<11 && Math.abs(x)<8) this.gem([x-.4,.13,z+.34],[.50,.33,.40],stone,5);
    }
    for(let i=0;i<10;i++){
      const angle=i*tau/10;
      const x=Math.cos(angle)*2.31,z=5.15+Math.sin(angle)*1.78;
      this.gem([x,.12,z],[.26,.20,.34],stone,5);
      if(i%3===0) this.gem([x,.38,z],[.12,.16,.15],rgb(151,198,117),5);
    }
    this.ring(0,.01,5.2,2.1,.03,rgb(155,161,91));
    this.ring(0,.012,5.2,1.78,.022,rgb(143,153,91));
  }

  grass(time,density){
    for(const {x,z,s,flower,i} of this.forest.grass.slice(0,Math.floor(154*density))){
      const bend=Math.sin(time*1.65+z+x)*s*.22;
      this.triangle([x-s*.22,0,z],[x+s*.20,0,z+.04],[x+bend,s,z+.12],leaf[(i+2)%4],false);
      if(flower) this.gem([x+bend,s,z+.12],[.045,.04,.044],i%2?gold:linen,4);
    }
  }

  avatar(time,pose,active,move) {
    const body=this.smooth;
    const skin=rgb(203,143,97);
    const tracking=active && pose;
    const stand={bend:0,knee:0,tilt:0,handX:.29,handY:-.43,charge:0,facing:body.facing};
    const target=tracking||stand;
    const easing=this.reduced?.28:.22;
    for(const key of ['bend','knee','tilt','handX','handY','charge']) body[key]+=(target[key]-body[key])*easing;
    body.facing+=((target.facing||1)-body.facing)*.065;
    const turn=body.facing*.28;
    const frame=(side,y,forward)=>[side*Math.cos(turn)-forward*Math.sin(turn)-.7,y,forward*Math.cos(turn)+side*Math.sin(turn)-.35];
    const hipsY=1.03-body.bend;
    const hipsZ=-.10-body.bend*.55;
    const cast=this.effect&&this.effectAge<.8 ? Math.sin(Math.PI*clamp(this.effectAge/.8,0,1)) : 0;
    const breath=(tracking?.009:.028)*Math.sin(time*2.55);
    const shoulders=hipsY+.52*Math.cos(body.tilt)+breath;
    const shoulderZ=hipsZ+.55*Math.sin(body.tilt);
    const hip=frame(0,hipsY,hipsZ);
    const shoulder=frame(0,shoulders,shoulderZ);
    const head=frame(0,shoulders+.29,shoulderZ+.04);
    const handY=clamp(shoulders+body.handY*.58,.22,1.91);
    const handZ=shoulderZ+body.handX*.50+cast*.14;
    this.ring(-.70,.017,-.36,.54,.14,rgb(76,97,67),22);
    if(body.charge>.08) {
      const color=move==='squat'?rgb(148,222,123):rgb(219,178,97);
      this.ring(-.70,.022,-.36,.61+body.charge*.45,.035,color,18);
      if(move==='squat') {
        const height=.26+body.charge*.62;
        this.ring(-.70,height,-.36,.63,.022,color,14);
        for(let i=0;i<6;i++) {
          const a=i*tau/6+time*.40;
          this.gem([-.7+Math.cos(a)*.64,height,-.36+Math.sin(a)*.64],[.025,.075,.025],color,4);
        }
      }
    }
    for(const s of [-1,1]){
      const hipJoint=frame(s*.19,hipsY,hipsZ);
      const foot=frame(s*.32,.075,s*.06+.025);
      const knee=elbowPoint(hipJoint,foot,.53,.52,frame(0,0,1).map((x,i)=>x-frame(0,0,0)[i]));
      this.link(hipJoint,knee,.152,.127,armor);
      this.link(knee,foot,.123,.085,dark);
      this.gem(knee,[.157,.13,.136],gold);
      this.link(foot,add(foot,[0,-.014,.23]),.116,.103,dark);
    }
    this.link(hip,shoulder,.245,.345,armor,8,.76);
    this.link(frame(0,hipsY+.07,hipsZ),frame(0,hipsY+.145,hipsZ),.255,.259,gold,8,.77);
    this.gem(add(shoulder,[.015,-.12,.24]),[.115,.12,.055],gold,4);
    this.link(shoulder,head,.090,.084,skin);
    this.link(add(head,[0,-.119,0]),add(head,[0,.115,0]),.15,.14,skin,8,.84);
    this.link(add(head,[0,.018,-.012]),add(head,[0,.221,-.026]),.177,.108,dark,8,.95);
    this.gem(add(head,[0,.076,.133]),[.14,.045,.039],gold,6);
    this.gem(add(head,[.063,.015,.135]),[.025,.018,.018],linen,4);
    this.gem(add(head,[-.063,.015,.135]),[.025,.018,.018],linen,4);
    const cloakTop=add(shoulder,[0,-.04,-.18]);
    let previous=null;
    for(let n=0;n<=6;n++) {
      const s=n/6-.5;
      const end=frame(s*.83,hipsY-.45+Math.abs(s)*.24,hipsZ-.35+Math.sin(time*2+s*8)*.075);
      const top=add(cloakTop,[s*.62,0,.04]);
      if(previous) this.quad(previous[0],top,end,previous[1],n%2?rgb(79,117,101):rgb(57,100,90));
      previous=[top,end];
    }
    for(const s of [-1,1]){
      const a=frame(s*.38,shoulders,shoulderZ);
      const hand=frame(s*.11,handY,handZ);
      const elbow=elbowPoint(a,hand,.32,.33,[s, -.75,.18]);
      this.gem(a,[.175,.166,.167],gold,7);
      this.link(a,elbow,.109,.091,armor);
      this.link(elbow,hand,.104,.076,linen);
      this.gem(hand,[.083,.075,.079],dark);
    }
    const grip=frame(0,handY,handZ);
    const headOfHammer=frame(.04,handY-.26+cast*.45,handZ+.55+cast*.23);
    this.link(grip,headOfHammer,.036,.051,bark);
    this.link(add(headOfHammer,[-.24,0,0]),add(headOfHammer,[.24,0,0]),.132,.132,dark,6);
    this.gem(headOfHammer,[.27,.157,.14],mix(gold,[.94,1,.8],body.charge*.68+cast*.25),6);
    this.gem(add(headOfHammer,[.25,0,0]),[.051,.103,.078],linen,5);
  }

  enemy(time,combat) {
    const boss=combat?.stageIndex>0;
    const phase=combat?.stageIndex||0;
    const defeated=combat?.state==='victory'||combat?.state==='rest';
    this.hp+=((combat?combat.hp/combat.stage.hp:1)-this.hp)*.1;
    const hit=this.impact*.22;
    const z=(boss?5.48:4.72)+hit;
    const size=boss?1.23:.83;
    const base=boss?1.48:1.13;
    const bob=Math.sin(time*(boss?1.65:2.30))*.075;
    const sink=defeated?.40:0;
    const world=(x,y,d)=>[x*size,y*size+bob-sink,z+d*size];
    const skin=defeated?stone:mix(stone,linen,this.impact*.72);
    const core=phase===1?rgb(152,229,121):phase===2?rgb(241,155,83):rgb(220,177,87);
    this.ring(0,.017,z,size*.65,.10,leaf[0],20);
    this.link(world(0,.57,0),world(0,base,0),.44*size,.62*size,skin,7);
    const face=world(0,base+.32,-.105);
    this.gem(face,[.45*size,.37*size,.38*size],skin,7);
    this.gem(world(0,base-.18,-.53),[.18*size,.28*size,.112*size],defeated?bark:core,5);
    for(const s of [-1,1]){
      const shoulder=world(s*.63,base-.05,0);
      const elbow=world(s*(.86+Math.sin(time*2)*.05),base-.50,.05);
      const fist=world(s*.74,base-.78,-.13-hit);
      this.gem(shoulder,[.37*size,.30*size,.36*size],phase===1?moss:skin,6);
      this.link(shoulder,elbow,.26*size,.21*size,skin);
      this.link(elbow,fist,.23*size,.28*size,bark);
      this.gem(fist,[.29*size,.34*size,.30*size],skin,6);
      this.link(world(s*.29,.60,0),world(s*.43,.06,.05),.227*size,.203*size,bark);
      this.gem(world(s*.45,.085,-.06),[.26*size,.13*size,.38*size],skin,6);
      this.gem(world(s*.17,base+.33,-.424),[.083*size,.043*size,.068*size],defeated?bark:core,5);
      if(boss) this.link(world(s*.22,base+.55,0),world(s*.60,base+1.03,.07),.115,0,phase===1?moss:bark,5);
    }
  }

  particles(time,limit) {
    for(let i=0;i<limit;i++){
      const x=Math.sin(i*31.39)*8+Math.sin(time*.36+i)*.35;
      const y=.31+(1+Math.sin(time*.52+i*47.2))*1.57;
      const z=1+((i*17)%29)*.55;
      const spark=.013+.015*(1+Math.sin(time*3+i))/2;
      this.gem([x,y,z],[spark,spark,spark],i%4?gold:linen,4);
    }
    if(!this.effect || this.effectAge>1.46)return;
    const t=this.effectAge;
    const {move,accent}=this.effect;
    const shockwave=move==='swing';
    const y=shockwave? .98 + Math.sin(t*3)*.25 : .025+t*.07;
    const z=shockwave? -.2+t*5 : -.20;
    const radius=.31+t*(shockwave?1.78:4.64);
    const wide=.045+(1-t/1.46)*.07;
    this.ring(-.42,y,z,radius,wide,accent,24);
    if(move==='lift') this.link([-.50,0,-.18],[-.50,Math.max(.03,2.25*(1-t)), -.18],.135*(1-t/1.46),.02,accent,5);
    for(let i=0;i<limit*.75;i++){
      const a=i*2.399;
      const r=radius*(.46+(i%9)*.079);
      const h=y+Math.max(.02,Math.sin(t*2.35)*(.25+i%7*.09));
      const s=.084*(1-t/1.46);
      this.gem([-.42+Math.cos(a)*r,h,z+Math.sin(a)*r],[s,s*(shockwave?1:1.9),s],i%3?accent:linen,4);
    }
  }

  render(now,pose,combat) {
    const [dpr,density,sparks,fps]=qualitySettings[this.quality];
    if(this.lastAt!==null&&now-this.lastAt<1000/fps-1.75)return false;
    this.lastAt=now;
    const canvas=this.useFallback?this.fallback:this.canvas;
    const pixel=Math.min(devicePixelRatio||1,this.useFallback?1:dpr);
    const W=Math.max(2,Math.round(canvas.clientWidth*pixel)),H=Math.max(2,Math.round(canvas.clientHeight*pixel));
    if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
    const time=now/1000;
    this.effectAge=this.effect?Math.max(0,(now-this.effect.time)/1000):Infinity;
    this.impact=Math.max(0,1-this.effectAge*1.4);
    this.configureView(time,combat);
    this.fy=1.70;
    this.fx=Math.min(2.19,this.fy*H/W);
    this.batchSize=0;
    this.triangles.length=0;
    const detail=this.useFallback?Math.min(density,.44):density;
    if(!this.terrain.has(detail)){
      this.capturing=[];
      this.environment(detail);
      this.terrain.set(detail,this.capturing);
      this.capturing=null;
    }
    for(const triangle of this.terrain.get(detail))this.project(triangle);
    this.grass(time,detail);
    this.avatar(time,pose,!!pose,combat?.move);
    this.enemy(time,combat);
    this.particles(time,this.useFallback?Math.min(19,sparks):sparks);
    if(this.useFallback) this.drawFallback(W,H);
    else {
      const gl=this.gl;
      gl.viewport(0,0,W,H);
      gl.clearColor(...sky,1);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.bufferData(gl.ARRAY_BUFFER,this.buffer.subarray(0,this.batchSize),gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES,0,this.batchSize/7);
    }
    return true;
  }

  drawFallback(w,h) {
    const ctx=this.context;
    if(!ctx)return;
    ctx.fillStyle='rgb(142,173,133)';
    ctx.fillRect(0,0,w,h);
    this.triangles.sort((a,b)=>b[0]-a[0]);
    for(const [,color,vertices] of this.triangles) {
      ctx.beginPath();
      vertices.forEach(([x,y,,z],i)=>ctx[i?'lineTo':'moveTo']((.5+x/z*.5)*w,(.5-y/z*.5)*h));
      ctx.closePath();
      ctx.fillStyle='rgb('+color.map(v=>Math.round(v*255)).join(',')+')';
      ctx.fill();
    }
  }
}
