import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';

// One complete six-second loop. Sample the rendered player on a uniform
// clock, independent of how long a software draw actually takes.
export async function motionStrip(page,file,shot){
  const {png,poses}=await page.evaluate(()=>{
    const c=document.querySelector('#gl-stage'),s=window.__MACROFRAME__;
    const saved=c.style.cssText, w=192,h=108;
    const strip=document.createElement('canvas');
    strip.width=12*w;strip.height=15*h;
    const ctx=strip.getContext('2d',{willReadFrequently:true});
    const poses=[];
    let previous,older,previousShift=0;
    try{
      s.setReducedMotion(false);
      c.style.setProperty('width',w/devicePixelRatio+'px','important');
      c.style.setProperty('height',h/devicePixelRatio+'px','important');
      for(let i=0;i<180;i++){
        const f=Math.min(143,i*24/30);
        s.setFrame(f);
        const {frame,track,driftXY,dollyZ}=s.getTelemetry();
        const x=i%12*w,y=Math.floor(i/12)*h;
        ctx.drawImage(c,x,y,w,h);
        const pixels=ctx.getImageData(x,y,w,h).data;
        let change=0,shimmer=0,shift=0;
        for(let j=0;previous && j<pixels.length;j++){
          change+=Math.abs(pixels[j]-previous[j]);
          shift+=pixels[j]-previous[j];
          if(older)shimmer+=Math.max(0,Math.abs(previous[j]-pixels[j])+Math.abs(previous[j]-older[j])-Math.abs(pixels[j]-older[j]))/2;
        }
        // Moving edges can reverse locally during a scroll. A flash also
        // reverses the mean exposure of the whole image.
        const flash=Math.sign(shift)===Math.sign(previousShift)?0:Math.min(Math.abs(shift),Math.abs(previousShift));
        poses.push({frame,track,position:[...driftXY,dollyZ],change:change/(3*w*h),
          flash:flash/(3*w*h),shimmer:shimmer/(3*w*h)});
        previousShift=shift;
        older=previous;previous=pixels;
      }
      return {png:strip.toDataURL(),poses};
    }finally{c.style.cssText=saved;s.setFrame(0)}
  });
  writeFileSync(file,Buffer.from(png.split(',')[1],'base64'));
  return analyzeMotion(poses,shot.move);
}

export function analyzeMotion(poses,{beats:[a,b,c,d],travel}){
  assert.equal(poses.length,180);
  const ease=t=>t<=0?0:t>=1?1:6*t**5-15*t**4+10*t**3;
  const delta=values=>values.slice(1).map((v,i)=>v-values[i]);
  const peak=values=>Math.max(...values.map(Math.abs));
  const rms=values=>Math.sqrt(values.reduce((sum,v)=>sum+v*v,0)/values.length);
  const expected=[],actual=[],holds=[];
  for(const [i,p] of poses.entries()){
    const f=Math.min(143,i*24/30);
    assert(Math.abs(f-p.frame)<1e-6,'Nonuniform motion clock at '+i);
    const baseline=ease((f-a)/(b-a))*(1-ease((f-c)/(d-c)));
    expected.push(baseline);
    actual.push(p.track);
    assert(p.position.length===3 && p.position.every((x,k)=>Math.abs(x-p.track*travel[k])<1e-7),
      'Camera departed from authored ray at '+i);
    if(f>=b && f<=c)holds.push(Math.abs(1-p.track));
  }
  const residual=actual.map((v,i)=>v-expected[i]);
  const jitter=rms(delta(residual)),jerk=values=>delta(delta(delta(values)));
  const maxJerk=peak(jerk(actual)),baselineJerk=peak(jerk(expected));
  const holdDrift=peak(holds),changes=poses.map(p=>p.change);
  const maxFlash=peak(poses.map(p=>p.flash));
  assert(holds.length>=2 && holdDrift<1e-7,'Missing or unstable camera hold');
  assert(peak(jerk(residual))<1e-6 && maxJerk<.03,'Excess camera jerk');
  assert(jitter<1e-7 && peak(residual)<1e-7,'Camera jitter or timing drift');
  assert(maxFlash<5 && peak(changes)>0,'Single-frame flash or static motion strip');
  return {frames:180,intervalMs:1000/30,jitter,maxJerk,baselineJerk,holdSamples:holds.length,
    holdDrift,maxFlash,maxShimmer:peak(poses.map(p=>p.shimmer)),meanAbsoluteChange:changes.reduce((a,b)=>a+b)/180,
    changeVariance:rms(changes)**2-(changes.reduce((a,b)=>a+b)/180)**2};
}
