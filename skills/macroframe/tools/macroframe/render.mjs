import {sheenProof} from './sheen-proof.mjs';
import {motionStrip} from './motion.mjs';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {paths} from './project.mjs';
import {validateParity} from './validate.mjs';
import {evaluateTimeline,projectRectUV} from './engine.mjs';
import {launchHeadlessShell} from './browser.mjs';

const bytes=url=>Buffer.from(url.split(',')[1],'base64');
const hash=data=>createHash('sha256').update(data).digest('hex');

async function pointerProof(page,file,dir,shot,check){
  const meta=JSON.parse(readFileSync(join(dir,'meta.json')));
  const {stage,windowRect:win}=meta;
  const plane=meta.heroSharpRects.control.plane;
  const records=[];
  let worstSrc=null, worstProj=null;
  for(let i=0;i<=572;i++){
    const f=i/4;
    const cursor=evaluateTimeline(f,shot,meta).cursor;
    if(!(cursor?.alpha>0))continue;
    const {bounds,rect,uv}=cursor;
    const srcGap=Math.min(...[bounds,rect].flatMap(b=>[
      (Math.min(uv[0],b.x)-win.x)*stage.width,
      (Math.min(uv[1],b.y)-win.y)*stage.height,
      (win.x+win.w-Math.max(uv[0],b.x+b.w))*stage.width,
      (win.y+win.h-Math.max(uv[1],b.y+b.h))*stage.height,
    ]));
    const projected=projectRectUV(shot,meta,f,{...rect,plane},1440/810);
    const projGap=Math.min(...projected.flatMap(([x,y])=>[x*1440,y*810,(1-x)*1440,(1-y)*810]));
    const rec={f,bounds,projected,srcGap,projGap};
    records.push(rec);
    if(!worstSrc || srcGap<worstSrc.srcGap)worstSrc=rec;
    if(!worstProj || projGap<worstProj.projGap)worstProj=rec;
  }
  assert.equal(records.length,check.cursorSamples);
  const winQuad=projectRectUV(shot,meta,worstProj.f,win,1440/810);
  const src='data:image/png;base64,'+readFileSync(join(dir,'parent.png')).toString('base64');
  const png=await page.evaluate(async ({src,win,winQuad,records,worstSrcIdx,worstProjIdx,srcClearance,projClearance})=>{
    const img=new Image();img.src=src;await img.decode();
    const pad=20,header=54,panelW=700,gap=20;
    const leftH=Math.round(panelW*img.height/img.width);
    const rightH=Math.round(panelW*810/1440);
    const bodyH=Math.max(leftH,rightH);
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=pad*2+panelW*2+gap;
    canvas.height=header+bodyH+pad+34;
    ctx.fillStyle='oklab(14% 0 0)';
    ctx.fillRect(0,0,canvas.width,canvas.height);

    const headerText=`${records.length} visible footprints · source ${srcClearance.toFixed(2)} pt · projected ${projClearance.toFixed(2)} px`;
    ctx.font='600 18px system-ui';
    ctx.fillStyle='oklab(97% 0 0)';
    ctx.fillText(headerText,pad,34);

    // (a) Source window clearance (pt)
    const lx=pad,ly=header;
    ctx.save();
    ctx.beginPath();ctx.rect(lx,ly,panelW,leftH);ctx.clip();
    ctx.drawImage(img,lx,ly,panelW,leftH);
    ctx.fillStyle='oklab(12% 0 0 / .54)';ctx.fillRect(lx,ly,panelW,leftH);
    const outlineSrc=r=>ctx.strokeRect(lx+r.x*panelW,ly+r.y*leftH,r.w*panelW,r.h*leftH);
    ctx.lineWidth=2;ctx.strokeStyle='oklab(94% 0 0)';outlineSrc(win);
    ctx.lineWidth=1;ctx.strokeStyle='oklab(80% -.09 -.09 / .16)';
    for(const r of records)outlineSrc(r.bounds);
    ctx.strokeStyle='oklab(85% -.08 -.06)';ctx.lineWidth=2;
    for(const i of [0,Math.floor(records.length/2),records.length-1])outlineSrc(records[i].bounds);
    if(worstSrcIdx>=0){
      ctx.strokeStyle='oklab(74% .18 .11)';ctx.lineWidth=2.5;
      outlineSrc(records[worstSrcIdx].bounds);
    }
    ctx.restore();
    ctx.font='500 14px system-ui';ctx.fillStyle='oklab(86% 0 0)';
    const ws=records[worstSrcIdx];
    ctx.fillText(`Source window clearance · min ${srcClearance.toFixed(2)} pt (f${ws.f})`,lx,header+bodyH+22);

    // (b) Projected 16:9 viewport (1440×810)
    const rx=pad+panelW+gap,ry=header;
    ctx.save();
    ctx.fillStyle='oklab(18% 0 0)';ctx.fillRect(rx,ry,panelW,rightH);
    ctx.beginPath();ctx.rect(rx,ry,panelW,rightH);ctx.clip();
    const drawQuad=(q,fill)=>{
      ctx.beginPath();
      q.forEach(([x,y],i)=>{const px=rx+x*panelW,py=ry+y*rightH;if(i)ctx.lineTo(px,py);else ctx.moveTo(px,py);});
      ctx.closePath();
      if(fill)ctx.fill();
      ctx.stroke();
    };
    ctx.strokeStyle='oklab(88% 0 0 / .7)';ctx.lineWidth=1.5;
    drawQuad(winQuad,false);
    // 8 px dashed safe margin inside 1440×810
    const mx=8/1440*panelW,my=8/810*rightH;
    ctx.save();ctx.setLineDash([6,4]);ctx.strokeStyle='oklab(78% .02 .14 / .85)';ctx.lineWidth=1.5;
    ctx.strokeRect(rx+mx,ry+my,panelW-2*mx,rightH-2*my);
    ctx.restore();
    ctx.lineWidth=1;ctx.strokeStyle='oklab(80% -.09 -.09 / .16)';
    for(const r of records)drawQuad(r.projected,false);
    ctx.strokeStyle='oklab(85% -.08 -.06)';ctx.lineWidth=2;
    for(const i of [0,Math.floor(records.length/2),records.length-1])drawQuad(records[i].projected,false);
    if(worstProjIdx>=0){
      ctx.strokeStyle='oklab(74% .18 .11)';ctx.fillStyle='oklab(74% .18 .11 / .22)';ctx.lineWidth=2.5;
      drawQuad(records[worstProjIdx].projected,true);
    }
    ctx.restore();
    ctx.strokeStyle='oklab(36% 0 0)';ctx.lineWidth=1;ctx.strokeRect(rx,ry,panelW,rightH);
    ctx.font='500 14px system-ui';ctx.fillStyle='oklab(86% 0 0)';
    const wp=records[worstProjIdx];
    ctx.fillText(`Projected 16:9 viewport (1440×810) · min ${projClearance.toFixed(2)} px (f${wp.f})`,rx,header+bodyH+22);

    return canvas.toDataURL();
  },{
    src,win,winQuad,records,
    worstSrcIdx:records.indexOf(worstSrc),
    worstProjIdx:records.indexOf(worstProj),
    srcClearance:check.minCursorInsetPx,
    projClearance:check.minViewportInsetPx ?? worstProj.projGap,
  });
  writeFileSync(file,bytes(png));
}

// Sample the actual eased trajectory, so changes in timing or easing cannot
// silently turn the proof into a sequence of nearly identical positions.
function sweepFrames(shot,meta){
  const [start,full,release,off]=shot.emphasis.beats;
  const at=target=>{
    let lo=start,hi=full;
    for(let i=0;i<48;i++){
      const f=(lo+hi)/2;
      if(evaluateTimeline(f,shot,meta).textSweep.progress<target)lo=f;
      else hi=f;
    }
    return (lo+hi)/2;
  };
  const settled=shot.modal?.exit[1] ?? Math.min(143,off+1);
  return [start,at(.25),at(.55),at(.85),full,settled];
}

async function sweepProof(page,file,shot,meta,theme,dir,check){
  const tiles=[],samples=[];
  for(const [i,f] of sweepFrames(shot,meta).entries()){
    const {src,pose,dimensions}=await page.evaluate(({f,settled})=>{
      const stage=window.__MACROFRAME__,c=document.querySelector('#gl-stage');
      stage.setFrame(f);
      const pose=stage.getTelemetry().textSweep;
      return {src:c.toDataURL(),pose,dimensions:settled?null:[c.width,c.height]};
    },{f,settled:i===5});
    const expected=evaluateTimeline(f,shot,meta).textSweep;
    assert(pose && Math.abs(pose.progress-expected.progress)<1e-5 &&
      Math.abs(pose.alpha-expected.alpha)<1e-5,'Text sweep playback differs from the timeline');
    const label=i===5?'Settled':Math.round(pose.progress*100)+'%';
    let crop;
    if(dimensions){
      const [w,h]=dimensions;
      const quad=projectRectUV(shot,meta,f,meta.textRect,w/h);
      const xs=quad.map(p=>p[0]*w),ys=quad.map(p=>p[1]*h);
      const center=a=>(Math.max(...a)+Math.min(...a))/2;
      const width=Math.min(w,Math.max((Math.max(...xs)-Math.min(...xs))*2.3,
        (Math.max(...ys)-Math.min(...ys))*3.2));
      const height=width*9/16;
      crop=[Math.max(0,Math.min(w-width,center(xs)-width/2)),
        Math.max(0,Math.min(h-height,center(ys)-height/2)),width,height];
    }
    tiles.push({src,crop,label:'f'+Number(f.toFixed(2))+'    '+label});
    samples.push({f,...pose});
  }
  await sheet(page,file,tiles,shot.title+' · '+theme+' · Full pass',3,570,321);
  const stats=await sheenProof(page,dir,meta,shot,check,samples.slice(0,5));
  return samples.map((s,i)=>({...s,...stats[i]}));
}

async function lessonProof(page,shot) {
  const l=shot.lesson;
  const beats=l.notes?.[0]?.beats ?? l.path ?? l.band ?? l.section ?? l.angle ?? l.iris ?? l.lockup.beats;
  const f=(beats[1]+beats[2])/2;
  const captures=await page.evaluate(f=>{
    const stage=window.__MACROFRAME__, canvas=document.querySelector('#gl-stage');
    const sample=frame=>{stage.setFrame(frame);return canvas.toDataURL()};
    stage.setReducedMotion(false);
    const bare=sample(f);
    stage.setLesson(true);
    const start=sample(0),end=sample(143),mid=sample(f),hold=sample(96);
    stage.setReducedMotion(true);
    const reduced=canvas.toDataURL();
    stage.setLesson(false);
    stage.setReducedMotion(false);
    return {start,end,hold,reduced,mid,bare};
  },f);
  const {start,end,hold,reduced,mid,bare}=captures;
  validateParity(...[start,end,hold,reduced].map(bytes));
  // Some lessons only change the lens. Their fully open pose may match
  // the base shot, whereas a visible caption must actually draw.
  if(l.notes?.length)assert(mid!==bare,'Invisible lesson caption in '+shot.id);
  return {frame:f,hashes:Object.fromEntries(Object.entries(captures).map(([k,v])=>[k,hash(bytes(v))]))};
}

async function sheet(page,file,tiles,title,cols=3,width=594,height=334){
  const data=await page.evaluate(async ({tiles,title,cols,width,height,jpeg})=>{
    const c=document.createElement('canvas'),ctx=c.getContext('2d');
    c.width=16+cols*(width+16);c.height=56+Math.ceil(tiles.length/cols)*(height+44);
    ctx.fillStyle='oklab(15% 0 0)';ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle='oklab(95% 0 0)';ctx.font='600 20px system-ui';ctx.fillText(title,16,30);
    ctx.font='500 14px system-ui';ctx.imageSmoothingQuality='high';
    for(const [i,t] of tiles.entries()){
      const img=new Image();img.src=t.src;await img.decode();
      const x=16+(i%cols)*(width+16),y=48+Math.floor(i/cols)*(height+44);
      const crop=t.crop??[0,0,img.width,img.height];
      const ratio=Math.min(width/crop[2],height/crop[3]);
      const w=crop[2]*ratio,h=crop[3]*ratio;
      ctx.drawImage(img,...crop,x+(width-w)/2,y+(height-h)/2,w,h);
      ctx.fillText(t.label,x,y+height+23,width);
    }
    return c.toDataURL(jpeg?'image/jpeg':'image/png',.95);
  },{tiles,title,cols,width,height,jpeg:file.endsWith('.jpg')});
  writeFileSync(file,bytes(data));
}

export async function render({project,root,shots,themes,out,command,chromium,executablePath,url,dpr,posters}){
  const full=command==='evidence',target=url||'http://127.0.0.1/index.html';
  const origin=new URL(target).origin;
  assert(['127.0.0.1','localhost','[::1]'].includes(new URL(target).hostname),'Only loopback previews');
  assert(dpr>=1 && dpr<=2);
  mkdirSync(join(out,'settled'),{recursive:true});
  const report={digest:project.digest,version:project.version,errors:[],scenes:[]};
  const allowed=new Set(['index.html',...paths(project)]);
  const browser=await launchHeadlessShell(chromium,executablePath);
  try {
    const page=await browser.newPage({viewport:{width:1440,height:930},deviceScaleFactor:dpr,reducedMotion:'reduce',serviceWorkers:'block'});
    page.on('pageerror',e=>report.errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')report.errors.push(m.text())});
    page.on('requestfailed',req=>report.errors.push(req.url()));
    page.on('response',r=>{if(r.status()>=400)report.errors.push(r.status()+' '+r.url())});
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin){report.errors.push('external '+u.origin);return r.abort()}
      if(url)return r.continue();
      const name=u.pathname.slice(1);
      return allowed.has(name)?r.fulfill({path:join(root,name)}):r.abort();
    });
    assert.equal((await page.goto(target)).status(),200);
    await page.waitForFunction(()=>window.__MACROFRAME__!=null);
    report.renderer=await page.evaluate(async digest=>{
      const stage=window.__MACROFRAME__;await stage.ready;stage.pause();
      const gl=document.querySelector('#gl-stage').getContext('webgl2');
      const map=JSON.parse(document.querySelector('#asset-map').textContent);
      const path=Object.entries(map).find(([k])=>k.endsWith('macroframe-contract.json'))[1];
      if((await (await fetch(path)).json()).digest!==digest)throw Error('Different release');
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
    },project.digest);
    assert.match(report.renderer,/SwiftShader/);
    for(const theme of themes){
      const contact=[];
      for(const shot of shots){
        const id=shot.id,key=id+':'+theme;
        const api=await page.evaluate(async ({id,theme})=>{
          const stage=window.__MACROFRAME__;stage.pause();
          if(stage.getTelemetry().theme!==theme)await stage.setTheme(theme);
          if(stage.getTelemetry().shotId!==id)await stage.setShot(id);
          stage.setReducedMotion(false);stage.pause();
          return stage.getTelemetry();
        },{id,theme});
        assert(api.theme===theme && api.shotId===id);
        const frames=full?(shot.frames??[0,24,44,56,60,68,76,96,120,143]):[0,56,96,143];
        const tiles=[], hashes={},samples=[], raw={};
        for(const f of [...new Set([0,...frames,96,143])]){
          const {src,t}=await page.evaluate(f=>{
            const stage=window.__MACROFRAME__;stage.setFrame(f);
            const c=document.querySelector('#gl-stage'),gl=c.getContext('webgl2');
            if(gl.getError())throw Error('WebGL draw error');
            const {liftedZ,panelAlpha,actions,cursor,commitProgress,press,textSweep,modal,canvasRenderer}=stage.getTelemetry();
            return {src:c.toDataURL(),t:{f,liftedZ,panelAlpha,actions,cursor,commitProgress,press,textSweep,modal,canvasRenderer}};
          },f);
          const data=bytes(src);
          hashes[f]=hash(data);samples.push(t);
          if([0,96,143].includes(f))raw[f]=data;
          if(f===96){
            writeFileSync(join(out,'settled',key.replace(':','-')+'-f096.png'),data);
            if(posters){
              writeFileSync(join(root,'layers',id,theme,'poster-settled.png'),data);
              if(id===project.shots[0].id && theme===project.themes[0])writeFileSync(join(root,'poster.png'),data);
            }
            contact.push({src,label:project.shots.find(s=>s.id===id).index+'   '+shot.title});
          }
          if(full){
            const detail=t.modal ? 'Modal '+Math.round(100*t.modal.alpha)+'%'+
              (t.modal.press>.95?'    Press':t.modal.commit>.99?'    Committed':'')
              : 'Z '+t.liftedZ.toFixed(4)+(t.press>.95?'    Press':'');
            tiles.push({src,label:'f'+String(f).padStart(3,'0')+'    '+detail});
          }
        }
        const reduced=await page.evaluate(()=>{
          const s=window.__MACROFRAME__;s.setReducedMotion(true);
          if(s.getTelemetry().frame!==96)throw Error('Wrong reduced frame');
          return document.querySelector('#gl-stage').toDataURL();
        });
        validateParity(raw[0],raw[143],raw[96],bytes(reduced));
        assert(new Set(Object.values(hashes)).size>=3,'Static shot '+key);
        if(full){
          const file=join(out,'strip-'+id+'-'+theme+'.png');
          await sheet(page,file,tiles,shot.title+' · '+theme,tiles.length>18?4:tiles.length%3===0?3:2);
          if(shot.pointer)await pointerProof(page,join(out,'proof-pointer-'+id+'-'+theme+'.png'),
            join(root,'layers',id,theme),shot,project.checks[key]);
          if(shot.surfaceLift){
            const dir=join(root,'layers',id,theme);
            const {stage,panelRect:p}=JSON.parse(readFileSync(join(dir,'meta.json')));
            const src=file=>'data:image/png;base64,'+readFileSync(join(dir,file)).toString('base64');
            const bed=await page.evaluate(async ({url,p})=>{
              const img=new Image();img.src=url;await img.decode();
              const c=document.createElement('canvas');c.width=Math.round(img.width*p.w);c.height=Math.round(img.height*p.h);
              c.getContext('2d').drawImage(img,-Math.round(img.width*p.x),-Math.round(img.height*p.y));return c.toDataURL();
            },{url:src('parent.png'),p});
            const layers=[{src:bed,label:'Empty bed'},{src:src('foreground.png'),label:'Initial'},{src:src('state-commit.png'),label:'Committed'}];
            const wide=p.w*stage.width>4*p.h*stage.height;
            await sheet(page,join(out,'proof-surface-'+id+'-'+theme+'.png'),layers,shot.title+' · '+theme,wide?1:3,wide?1080:540,wide?180:340);
          }
        }
        // The contract's samples field counts quarter-frame checks. Keep the
        // measured playback poses separate from that count.
        const result={key,hashes,telemetry:samples,reduced:hash(bytes(reduced)),...project.checks[key]};
        if(shot.lesson)result.lesson=await lessonProof(page,shot);
        if(shot.emphasis?.mode==='text-sweep'){
          const meta=JSON.parse(readFileSync(join(root,'layers',id,theme,'meta.json')));
          await page.evaluate(()=>window.__MACROFRAME__.setReducedMotion(false));
          result.sweep=await sweepProof(page,join(out,'proof-text-sweep-'+id+'-'+theme+'.png'),shot,meta,theme,join(root,'layers',id,theme),project.checks[key]);
        }
        if(shot.canvasModule){
          const times=Array.from({length:13},(_,i)=>40+i*0.4);
          const poses=await page.evaluate(times=>{
            const s=window.__MACROFRAME__;s.setReducedMotion(false);
            return times.map(f=>{s.setFrame(f);return {src:s.getLiveCanvas().toDataURL(),label:'f'+f.toFixed(1)}});
          },[...times,0,45,56,60,68,76,84,90,96,110,40]);
          result.sourceHashes=poses.map(t=>hash(bytes(t.src)));
          assert.equal(new Set(result.sourceHashes.slice(0,13)).size,13,'Repeated 60 Hz canvas pose');
          assert.equal(result.sourceHashes[0],result.sourceHashes.at(-1),'Canvas seek mismatch');
          await sheet(page,join(out,'proof-canvas-'+id+'-'+theme+'.png'),poses.slice(times.length,-1),shot.title+' · '+theme+' · Live source',5,440,324);
        }
        result.motion=await motionStrip(page,join(out,'motion-'+id+'-'+theme+'.png'),shot);
        report.scenes.push(result);
        assert.deepEqual(report.errors,[]);
        console.log(key,'PASS',result.cursorSamples,'pointer samples',result.minCursorInsetPx,'minimum inset');
      }
      if(full)await sheet(page,join(out,'contact-sheet-all'+shots.length+'-'+theme+'.jpg'),contact,project.title+' · '+project.version+' · '+theme,Math.min(2,shots.length),800,450);
    }
    assert.deepEqual(report.errors,[]);
    return report;
  } finally {
    await browser.close();
    writeFileSync(join(out,'evidence-report.json'),JSON.stringify(report,null,2));
  }
}
