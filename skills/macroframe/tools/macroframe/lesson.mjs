// Optional, resolution-independent annotations. These contain no interface
// artwork. Each measurement comes from the very pose being photographed.
const W=1600, H=900;
const dark='oklab(17% 0 0)', paper='oklab(99% 0 0)';
const sans='system-ui, sans-serif';
const mono='Menlo, ui-monospace, monospace';
const mix=(a,b,t)=>a+(b-a)*t;
const xy=([x,y])=>[W*x,H*y];
const smooth=x=>x<=0?0:x>=1?1:x*x*(3-2*x);

function line(g,points,weight=1.5,opacity=1){
  g.save();
  g.lineWidth=weight;
  g.globalAlpha*=opacity;
  g.beginPath();
  for(const p of points)g.lineTo(...p);
  g.stroke();
  g.restore();
}

function dot(g,[x,y],r,hollow=false){
  g.beginPath();
  g.arc(x,y,r,0,Math.PI*2);
  if(hollow)g.stroke();else g.fill();
}

// Slice the projected field at the chosen blur radius. Focal breathing
// changes BOTH rails, even when the camera and the anchor stay still.
function band(g,{cfg,contour,project}){
  const limit=cfg.lesson.radius ?? .10;
  for(const side of [-1,1]){
    const ends=contour(limit*side);
    if(!ends)continue;
    const [a,b]=ends.map(uv=>xy(project(...uv)));
    const theta=Math.atan2(b[1]-a[1],b[0]-a[0]);
    const center=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    g.save();
    g.translate(...center);
    g.rotate(theta);
    line(g,[[-4500,0],[4500,0]],1.32,.51);
    // These divisions correspond to equal intervals in stage space, so
    // their projected spacing falls off towards the vanishing point.
    for(let i=-100;i<=100;i++){
      const uv=ends[0].map((v,j)=>mix(v,ends[1][j],(i+36)/72));
      const pt=xy(project(...uv));
      if(pt[0]<-20||pt[0]>W+20||pt[1]<-20||pt[1]>H+20) continue;
      const x=(pt[0]-center[0])*Math.cos(theta)+(pt[1]-center[1])*Math.sin(theta);
      const major=i%6===0;
      line(g,[[x,0],[x,side*(major?15:6)]],major?1.65:1.18,major?.74:.49);
    }
    g.restore();
  }
}

// Sample the same cubic, clamp and easing as the sprite, including its
// hotspot. Dots mark equal time, NOT equal distances along the curve.
function path(g,{ev,cfg,meta,project,poseAt}){
  const face=!cfg.persistentPlate && meta.heroSharpRects.control.plane==='elevated';
  const point=f=>xy(project(...poseAt(f).cursor.uv,face?ev.liftedZ:0,face));
  const [start,arrive]=cfg.pointer?.approach ?? [cfg.pointer?.trigger && cfg.modal ? cfg.modal.trigger[2] : 8, 46];
  const end=point(arrive);
  const left=[],right=[];
  for(let i=0;i<=76;i++){
    const f=start+(arrive-start)*i/76;
    const p=point(f);
    if(Math.hypot(p[0]-end[0],p[1]-end[1])<19)continue;
    (f<ev.f ? left:right).push(p);
  }
  if(left.length&&right.length)left.push(right[0]);
  line(g,left,1.7,.36);
  line(g,right,1.9,.77);
  for(let i=1;i<=7;i++){
    const f=start+(arrive-start)*i/8;
    const p=point(f);
    if(f>ev.f && Math.hypot(p[0]-end[0],p[1]-end[1])>24)dot(g,p,3.6);
  }
  g.lineWidth=1.7;
  dot(g,end,14,true);
  dot(g,end,3);
}

function focusReading({cfg,meta,mats}){
  const points=cfg.focusTrack.map(([,id])=>meta.anchors[id]);
  const span=(p,s)=>{
    const values=points.map(r=>r[p]+r[s]/2);
    return Math.max(...values)-Math.min(...values);
  };
  const axis=span('x','w')>span('y','h') ? 0 : 1;
  return {axis:'xy'[axis],position:mats.focusCenterUV[axis]};
}

export function readout(key,{cfg,ev,mats,meta}){
  switch(key){
    case 'pointer.hotspot': return '['+(cfg.pointer.hotspot??[.5,.5]).map(n=>Number(n.toFixed(3))).join(', ')+']';
    case 'cursor.uv': return '['+ev.cursor.uv.map(n=>n.toFixed(3)).join(', ')+']';
    case 'focusTrack': {
      const {axis,position}=focusReading({cfg,meta,mats});
      return axis+' '+(position*100).toFixed(1)+'%';
    }
    case 'tiltRxDeg': return Number(cfg.camera.tiltRxDeg.toFixed(1)).toFixed(1).replace('-','−')+'°';
    case 'aperture': return cfg.aperture.toFixed(2);
    case 'elevatedZ': return cfg.elevatedZ.toFixed(3);
    case 'liftedZ': return ev.liftedZ.toFixed(3);
    case 'modal.scale': return ev.modal.scale.toFixed(2)+'×';
    case 'text-sweep': return Math.round(ev.textSweep.progress*100)+'%';
    case 'zoom': return cfg.zoom.toFixed(2)+'×';
    case 'focusRowAlign': return cfg.focusRowAlign.toFixed(2);
    case 'beacon': return Math.round(ev.beacon*100)+'%';
    default: throw new RangeError('Unknown measurement '+key);
  }
}

function caption(g,state,note,t){
  const {label,metric,corner='nw'}=note;
  const right=corner.endsWith('e'), upper=corner.startsWith('n');
  const x=right?W-92:92, y=(upper?111:H-122)+(1-t)*6;
  g.save();
  g.textAlign=right?'right':'left';
  const labelFont='540 53px '+sans;
  const numberFont='400 31px '+mono;
  g.font=numberFont;
  g.letterSpacing='-.5px';
  const num=readout(metric,state);
  const keyWidth=g.measureText(metric).width;
  const nWidth=g.measureText(num).width;
  const start=right?x-keyWidth-20-nWidth:x;
  const scale=metric==='focusTrack' && !state.cfg.lesson.band;
  g.font=labelFont;
  g.letterSpacing='-.8px';
  if(note.veil){
    const light=(state.cfg.lesson.tone??state.meta.appearance)==='light';
    const size=Math.max(Math.min(690,g.measureText(label).width),keyWidth+20+nWidth);
    // A pale wash that extends past a bright surface can haze the
    // neighbouring dark controls. Feather it around the actual type.
    const width=light ? size*.5+58 : 520;
    const center=light ? x+(right?-1:1)*(size*.5-16) : (right ? W-274 : 274);
    g.save();
    g.translate(center,y+(light && scale ? 21 : 8));
    g.scale(1,light ? (scale ? 144 : 124)/width : .55);
    const wash=g.createRadialGradient(0,0,0,0,0,width);
    wash.addColorStop(0,light?'oklab(98% 0 0 / .97)':'oklab(4% 0 0 / .68)');
    wash.addColorStop(light ? .70 : .58,light?'oklab(98% 0 0 / .89)':'oklab(4% 0 0 / .44)');
    wash.addColorStop(1,light?'oklab(98% 0 0 / 0)':'oklab(4% 0 0 / 0)');
    g.fillStyle=wash;
    g.fillRect(-width,-width,width*2,width*2);
    g.restore();
  }
  g.fillText(label,x,y,690);
  g.font=numberFont;
  g.letterSpacing='-.5px';
  g.textAlign='left';
  g.fillText(num,start+keyWidth+20,y+51);
  g.globalAlpha*=.83;
  g.fillText(metric,start,y+51);
  // When full-width contours would obscure a control, show the focus
  // position beside the readout. Distance follows the stage, not time.
  if(scale){
    const width=keyWidth+20+nWidth, v=y+81;
    const focus=start+width*focusReading(state).position;
    for(let i=0;i<=40;i++){
      const u=start+width*i/40;
      if(Math.abs(u-focus)<8)continue;
      const major=i%5===0;
      line(g,[[u,v],[u,v+(major?10:4)]],major?2:1.5,major?.74:.46);
    }
    line(g,[[focus,v-6],[focus,v+11]],5);
  }
  g.restore();
}

// A stack of aperture blades. Their planar projection is an optical mark
// which closes into a wordmark. No external font, image or runtime clock.
function lockup(g,{title},t){
  g.save();
  // Empty the optical field first. Leave a short clean interval before
  // introducing the mark so its typography never overlaps the subject.
  g.globalAlpha=smooth(t/.34);
  g.fillStyle=paper;
  g.fillRect(0,0,W,H);
  if(t<=.45){g.restore();return}
  g.fillStyle=dark;
  g.translate(W/2,H/2);
  g.font='600 114px '+sans;
  g.letterSpacing='-5px';
  g.textBaseline='middle';
  const width=g.measureText(title).width;
  const x=-(width+163)*.5;
  g.save();
  g.translate(x+58,0);
  g.rotate(-.28);
  for(let i=-5;i<=5;i++){
    const blade=smooth((t-.45-Math.abs(i)*.014)/.34);
    if(!blade)continue;
    g.save();
    g.globalAlpha*=blade;
    g.translate(i*10.8,(1-blade)*9);
    g.scale(.44+.56*blade,.77+.23*blade);
    g.transform(1,0,.22,1,0,0);
    const r=54*Math.sqrt(1-(i/5.6)**2);
    g.beginPath();
    g.roundRect(-3.9,-r,7.8,r*2,3.9);
    g.fill();
    g.restore();
  }
  g.restore();
  const type=smooth((t-.51)/.43);
  g.globalAlpha*=type;
  g.fillText(title,x+163,(1-type)*15+5);
  g.restore();
}

export function drawLesson(g,state){
  const {cfg,meta,envelope}=state;
  const lesson=cfg.lesson;
  g.scale(g.canvas.width/W,g.canvas.height/H);
  g.lineCap='round';
  const ink=(lesson.tone ?? meta.appearance)==='light'?dark:paper;
  g.fillStyle=g.strokeStyle=ink;
  let visible=false;
  const draw=(beats,fn)=>{
    if(!beats)return;
    const t=envelope(beats);
    if(t<=.0001)return;
    g.save();
    g.globalAlpha=t;
    fn(t);
    g.restore();
    visible=true;
  };
  draw(lesson.band,()=>band(g,state));
  draw(lesson.path,()=>path(g,state));
  for(const note of lesson.notes??[])draw(note.beats,t=>caption(g,state,note,t));
  if(lesson.lockup){
    const progress=envelope(lesson.lockup.beats,true);
    if(progress>0){lockup(g,lesson.lockup,progress);visible=true}
  }
  return visible;
}
