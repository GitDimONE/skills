import {cameraFamily,framing} from './framing.mjs';
import {analyzeMotion} from './motion.mjs';
import {checkPixels} from './sheen-proof.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { nativeLayers } from './native-import.mjs';
import {checkReviewPath,createOutput,regions} from './native.mjs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import * as engine from './engine.mjs';
import { evaluateTimeline as timeline, textSweepPose, resolveLens, computeShotMatrices,
  focusContour, computeAbsCoC, computeEffectiveCamZ } from './engine.mjs';
import { validateEmphasis, validateModal, validateLesson, load } from './project.mjs';
import { applyShotPreset, CAMERA_PRESETS, SHOT_PRESETS } from './presets.mjs';
import { readout } from './lesson.mjs';
import { validateShot, validatePaint, validateParity, validateTextRect, textPaint, zoomLimits,
  validateModalRects, validateModalActions } from './validate.mjs';

function png(width, height, draw) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const c = draw(x, y);
      raw.set(c, row + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length); b.write(type, 4); data.copy(b, 8);
    // Independent CRC for the native PNG reader.
    let crc = 0xffffffff;
    for (const v of b.subarray(4, 8 + data.length)) { crc ^= v; for (let k=0;k<8;k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    b.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8]=8; ihdr[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export async function selfTest() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'macroframe-'));
  const passed = [];
  try {
    const cli = fileURLToPath(new URL('./bin/macroframe.mjs', import.meta.url));
    const version = execFileSync(process.execPath, [cli, '--version'], {encoding:'utf8'});
    assert.match(version, /^\d+\.\d+\.\d+\n$/);
    passed.push('CLI --version');
    const plan = {width:100,height:50,areas:[{name:'control',rect:[4,8,32,24]}]};
    assert.throws(()=>regions(plan,true),/Pin each/);
    plan.areas[0].sha256='a'.repeat(64);
    assert.doesNotThrow(()=>regions(plan,true));
    for(const rect of [[0,0,100,50],[-1,0,10,10],[90,0,20,20],[0,0,0,10]]) {
      assert.throws(()=>regions({...plan,areas:[{name:'test',rect}]}));
    }
    passed.push('native region bounds and required review pins');
    const burst={width:100,height:50,samples:12,areas:[{name:'detail',rect:[1,2,40,30]}]};
    assert.doesNotThrow(()=>regions(burst,false,true));
    assert.throws(()=>regions(burst),/samples/);
    assert.throws(()=>regions({...burst,samples:61},false,true),/samples/);
    assert.throws(()=>regions({...plan,samples:2},false,true),/unpinned/);
    passed.push('window bursts are bounded and review only');

    const nested=path.join(dir,'.smoke-tmp','project','new');
    assert.doesNotThrow(()=>createOutput(nested,true));
    assert.throws(()=>createOutput(nested,true),{code:'EEXIST'});
    assert.throws(()=>checkReviewPath(path.join(path.parse(dir).root,'other','out')),/private/);
    passed.push('new nested review paths stay under scratch');

    const white=[242,242,242], ink=[24,38,52];
    const stroke = (x,y,shift=0) => ((y===35+shift && x>=40 && x<72) || (x===40+shift && y>=35 && y<58) || (y===57+shift && x>=40 && x<72)) ? ink : white;
    const parent = draw => writeFileSync(path.join(dir,'parent.png'),png(480,360,draw));
    parent(()=>white);
    writeFileSync(path.join(dir,'foreground.png'),png(288,216,stroke));
    writeFileSync(path.join(dir,'state-commit.png'),png(288,216,(x,y)=>stroke(x,y,8)));
    const rect={x:.2,y:.2,w:.6,h:.6};
    const meta={stage:{width:160,height:120,dpr:3},panelRect:rect,bedRect:rect,windowRect:{x:0,y:0,w:1,h:1},panelRadiusPx:0};
    const cfg={id:'sample',elevatedZ:.05,surfaceLift:true,rayCompensateLift:false,persistentPlate:false,pointer:true};
    function evaluateTimeline(f){
      const t=Math.min(1,f/96,(143-f)/47);
      return {cursor:{alpha:1,rect:{x:.3,y:.3,w:.1,h:.1},bounds:{x:.3+.1*t,y:.3,w:.1,h:.1},uv:[.35+.1*t,.35]},
        liftedZ:.05*t,panelAlpha:1,driftXY:[.02*t,0],dollyZ:.5*t};
    }
    const projection=(_cfg,_meta,_f,{x,y,w,h})=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
    const check=(fn=evaluateTimeline,data=meta,projectRectUV=projection)=>validateShot(cfg,
      {...data,heroSharpRects:{control:rect}},{...engine,evaluateTimeline:fn,projectRectUV},dir);
    const good=Buffer.from([1]),bad=Buffer.from([2]);
    check();
    validatePaint('color:oklab(80% 0 0)');
    validateParity(good,good,good,good);
    passed.push('valid positive control');
    function rejects(name,fn,why){assert.throws(fn,why);passed.push(name)}
    rejects('cursor footprint',()=>check(f=>{
      const ev=evaluateTimeline(f);
      if(f===21.25)ev.cursor.bounds.x=.95;
      return ev;
    }),/Cursor escapes/);
    for(const side of ['source','viewport']){
      rejects('faint '+side+' cursor',()=>check(f=>{
        const ev=evaluateTimeline(f);
        if(f===21.25){
          ev.cursor.alpha=.0001;
          if(side==='source')ev.cursor.bounds.x=7.99/meta.stage.width;
        }
        return ev;
      },meta,(c,m,f,r)=>projection(c,m,f,f===21.25 && side==='viewport'?{...r,y:7.99/810}:r)),/Cursor escapes/);
    }
    cameraFamily([cfg,cfg],engine);
    const flat={camera:{tiltRxDeg:0,tableSpinDeg:0,camRollDeg:0}};
    rejects('flat shot',()=>cameraFamily([flat],engine),/Flat camera/);
    rejects('flat set',()=>cameraFamily([flat,flat],engine),/Flat camera/);
    const reverse={camera:{tiltRxDeg:-28,tableSpinDeg:-26,camRollDeg:9},cameraGroup:'reverse'};
    cameraFamily([cfg,reverse],engine);
    rejects('grouped flat',()=>cameraFamily([cfg,{...flat,cameraGroup:'front'}],engine),/Flat camera/);
    rejects('mixed group',()=>cameraFamily([{...cfg,cameraGroup:'reverse'},reverse],engine),/Mixed camera/);
    rejects('empty camera group',()=>cameraFamily([{...cfg,cameraGroup:''}],engine),/Invalid camera/);
    passed.push('independent study sets retain camera family checks');
    for(const axis of ['tiltRxDeg','tableSpinDeg','camRollDeg'])
      rejects('flattened '+axis,()=>cameraFamily([cfg,{camera:{[axis]:0}}],engine),/Mixed camera/);
    const dense={subject:'dense-form'};
    const form={...meta,panelRect:null,anchors:{activeRegion:{...rect,plane:'parent'}},heroSharpRects:{control:{plane:'parent',x:.35,y:.4,w:.2,h:.1}}};
    framing(dense,form,{projectRectUV:projection});
    passed.push('dense form band');
    rejects('missing active region',()=>framing(dense,{...form,anchors:{}},engine),/activeRegion/);
    for(const [name,r] of [['row',form.heroSharpRects.control],['menu',form.windowRect],
      ['tiny',{...rect,h:.32}],['oversized',{...rect,y:.05,h:.9}]]){
      rejects('dense '+name,()=>framing(dense,{...form,anchors:{activeRegion:{...r,plane:'parent'}}},
        {projectRectUV:projection}),/activeRegion|Active scale/);
    }
    rejects('quarter-frame void',()=>framing(dense,form,{projectRectUV:(c,m,f,r)=>
      projection(c,m,f,f===53.25 && r===form.windowRect?{...r,x:.18}:r)}),/Empty window/);
    const move={travel:[.01,.05,.7],beats:[6,84,110,143],name:'Rise'};
    const poses=Array.from({length:180},(_,i)=>{
      const frame=Math.min(143,i*.8),{track,driftXY,dollyZ}=timeline(frame,{move,persistentPlate:true},{});
      return {frame,track,position:[...driftXY,dollyZ],change:1,flash:0,shimmer:0};
    });
    const baseline=analyzeMotion(poses,move);
    assert(baseline.jitter<1e-12 && baseline.holdDrift===0 && baseline.maxJerk<.002);
    passed.push('180-frame quintic baseline');
    for(const [name,i,amount,why] of [['jitter',42,2e-7,/jitter/],['jerk',24,.01,/jerk/],['hold',124,.02,/hold/]]){
      const fault=structuredClone(poses);
      fault[i].track+=amount;
      fault[i].position=move.travel.map(x=>x*fault[i].track);
      rejects('motion '+name,()=>analyzeMotion(fault,move),why);
    }
    rejects('flash',()=>analyzeMotion(poses.map((p,i)=>i===34?{...p,flash:7}:p),move),/flash/);
    const rgb=Buffer.alloc(30,100),mask=Buffer.from([0,1,0,0,0,1,0,0,1,0]);
    const outputs=[-1,1,5,8,-1].map(p=>{
      const out=Buffer.alloc(40,100);
      if(p>=0)out.fill(160,p*4,p*4+3);
      return out;
    });
    checkPixels(rgb,mask,10,outputs);
    passed.push('continuous neutral light');
    const faulty=outputs.map(buf=>Buffer.from(buf));
    faulty[2][0]++;
    rejects('one code off ink',()=>checkPixels(rgb,mask,10,faulty),/spill/);
    faulty[2][0]--;faulty[2][22]+=20;
    rejects('blue shift',()=>checkPixels(rgb,mask,10,faulty),/neutral/);
    rejects('restarted light',()=>checkPixels(rgb,mask,10,outputs.toReversed()),/reversing/);
    validatePaint('body { font-family: "Crimson Text", serif; color: var(--red, oklab(80% 0 0)) }');
    passed.push('quoted font and custom property names');
    for(const css of ['border-top:1px solid red','--x:var(--ink, rebeccapurple)','filter:drop-shadow(0 0 blue)',
      'body { background: url("data:image/svg+xml;utf8,<svg fill=red/>"); }',
      'background:url(data:image/svg+xml,%3Csvg%20fill%3D%22blue%22%2F%3E)',
      'background:url("data:image/png;base64,AA==") var(--x,red)',
      'background:url("data:image/svg+xml;base64,'+Buffer.from('<svg fill="green"/>').toString('base64')+'")',
      'color:var(--x, var(--y, green))','outline:oklab(50% 0 0) ! important','background:var(--x,#abc)'])
      rejects('CSS '+css,()=>validatePaint(css),/paint/);
    rejects('orbit',()=>check(f=>({...evaluateTimeline(f),driftXY:[f*(143-f)/1e5,0]})),/Curved/);
    rejects('misaligned recess',()=>check(evaluateTimeline,{...meta,bedRect:{...rect,x:.24}}),/Misaligned/);
    parent((x,y)=>stroke(x-96,y-72));
    rejects('duplicate glyphs',()=>check(),/Duplicate/);
    for(const css of ['#123456','rgb(1 2 3)','hsl(20 30% 40%)','rebeccapurple']){
      rejects('paint '+css,()=>validatePaint('color:'+css),/paint/);
    }
    rejects('loop seam',()=>validateParity(good,bad,good,good),/seam/);
    rejects('reduced motion',()=>validateParity(good,good,good,bad),/Reduced/);

    const emphasis = { mode: 'text-sweep', beats: [30, 50, 70, 80] };
    for (const setting of [undefined, { mode: 'beacon' }]) {
      validateEmphasis(setting);
      assert.equal(textSweepPose(40, setting), null);
    }
    validateEmphasis(emphasis);
    validateEmphasis({...emphasis,angle:115,width:.4,strength:.78,softness:.9});
    const pose = frame => textSweepPose(frame, emphasis);
    assert.deepEqual(pose(29), { progress: 0, alpha: 0 });
    assert.equal(pose(30).progress, 0);
    assert.deepEqual(pose(50), { progress: 1, alpha: 1 });
    assert.deepEqual(pose(70), pose(50));
    assert.deepEqual(pose(80), { progress: 1, alpha: 0 });
    assert.ok(pose(75).alpha > 0 && pose(75).alpha < 1 && pose(75).progress === 1);
    passed.push('text sweep attack, hold and release');

    const stage = { width: 200, height: 100 };
    const stageRect = (x, y, w, h) => ({
      x: x / stage.width, y: y / stage.height, w: w / stage.width, h: h / stage.height,
      plane: 'parent',
    });
    const icon = stageRect(22, 40, 12, 12);
    const textMeta = {
      stage,
      heroSharpRects: { control: stageRect(22, 38, 150, 16) },
      textInkRect: stageRect(40, 39, 46, 14),
      textRect: stageRect(38.5, 37.5, 49, 17),
    };
    validateTextRect({ emphasis }, textMeta);
    assert.ok(textMeta.textRect.x > icon.x + icon.w);
    const right = textMeta.textRect.x + textMeta.textRect.w;
    assert.ok(right < textMeta.heroSharpRects.control.x + textMeta.heroSharpRects.control.w);
    for (let frame = 30.25; frame <= 50; frame += 0.25) {
      const progress = pose(frame).progress;
      assert.ok(progress > pose(frame - 0.25).progress && progress <= 1);
      assert.ok(textMeta.textRect.x + textMeta.textRect.w * progress <= right);
    }
    passed.push('text sweep geometry excludes icon and trailing row');

    for (const [name, setting] of [
      ['unknown mode', { mode: 'underline' }],
      ['upright band', {...emphasis,angle:90}],
      ['wrong band angle', {...emphasis,angle:180}],
      ['unbounded shine', {...emphasis,strength:1.01}],
      ['empty light band', {...emphasis,width:0}],
      ['hard edge', {...emphasis,softness:0}],
      ['shine applied to beacon', {mode:'beacon',angle:115}],
      ['missing beats', { mode: 'text-sweep' }],
      ['unordered beats', { ...emphasis, beats: [30, 50, 50, 80] }],
      ['out-of-range beats', { ...emphasis, beats: [30, 50, 70, 144] }],
    ]) {
      rejects(name, () => validateEmphasis(setting), /emphasis|beats/);
    }
    rejects('missing text ink box', () => validateTextRect({ emphasis }, { ...textMeta, textInkRect: undefined }), /bounds/);
    rejects('excessive text padding', () => validateTextRect({ emphasis }, {
      ...textMeta, textRect: stageRect(35, 37.5, 56, 17),
    }), /padding/);
    rejects('text plane mismatch', () => validateTextRect({ emphasis }, {
      ...textMeta, textRect: { ...textMeta.textRect, plane: 'elevated' },
    }), /plane/);

    const modal = { trigger: [1, 6, 9, 15], enter: [10, 26], exit: [103, 119], scale: 0.955, offsetY: 10 };
    const modalCfg = {
      modal, persistentPlate: true,
      sequences: { select: { alpha: [52, 104] }, open: { alpha: [104, 123] } },
    };
    const windowRect = { x: 0, y: 0, w: 1, h: 1 };
    const modalMeta = {
      stage,
      opening: true,
      windowRect,
      actions: ['select', 'open'].map(id => ({ id, files: [id + '.png'], rect: windowRect })),
      triggerRect: stageRect(168, 8, 24, 12),
      modalRect: stageRect(45, 24, 110, 56),
      modalRadiusPx: 8,
    };
    validateModal(undefined);
    validateModal(modal);
    validateModalRects(modalCfg, modalMeta);
    validateModalActions(modalCfg, modalMeta);
    passed.push('modal beats and native geometry');
    const swap = frame => timeline(frame, {
      ...cfg, pointer:false, sequences: { change: {alpha:[60,60]} },
    }, {...meta, actions:[{id:'change',files:['changed.png']}]}).actions[0].alpha;
    assert.deepEqual([59.75,60,96,142.75,143].map(swap),[0,1,1,1,0]);
    passed.push('discrete action swap and loop reset');
    const modalAt = frame => timeline(frame, modalCfg, modalMeta).modal;
    assert.equal(modalAt(0).alpha, 0);
    assert.equal(modalAt(6).press, 1);
    assert.equal(modalAt(10).alpha, 0);
    assert.ok(modalAt(18).alpha > 0 && modalAt(18).alpha < 1);
    assert.ok(modalAt(18).scale > modal.scale && modalAt(18).scale < 1);
    assert.equal(modalAt(26).offsetY, 0);
    assert.equal(modalAt(96).alpha, 1);
    assert.ok(modalAt(111).alpha > 0 && modalAt(111).alpha < 1);
    assert.equal(modalAt(103).commit, 0);
    assert.ok(modalAt(104).commit > 0);
    assert.equal(modalAt(119).alpha, 0);
    assert.equal(modalAt(119).commit, 1);
    assert.equal(modalAt(143).returnProgress, 1);
    assert.equal(modalAt(143).commit, 0);
    passed.push('modal press, entrance, exit and return');
    const cutModal={...modalCfg,modal:{...modal,commit:'cut'}};
    validateModal(cutModal.modal);
    const resultAt=f=>timeline(f,cutModal,modalMeta).modal;
    assert.deepEqual([103.99,104,110,119,122.99,123,143].map(f=>resultAt(f).commit),[0,1,1,1,1,0,0]);
    assert.equal(resultAt(110).alpha,modalAt(110).alpha);
    passed.push('discrete modal results keep their moving face');
    rejects('unknown modal commit',()=>validateModal({...modal,commit:'both'}),/commit/);
    rejects('missing modal result', () => validateModalActions(modalCfg, {
      ...modalMeta, actions: modalMeta.actions.slice(0, 1),
    }), /result/);
    rejects('reversed modal actions', () => validateModalActions(modalCfg, {
      ...modalMeta, actions: [...modalMeta.actions].reverse(),
    }), /commit/);
    rejects('sweep during dismissal', () => validateModalActions({
      ...modalCfg, emphasis: { mode: 'text-sweep', beats: [56, 82, 96, 112] },
    }, modalMeta), /open modal/);
    rejects('unordered modal entrance', () => validateModal({ ...modal, enter: [26, 10] }), /modal|enter/i);
    rejects('missing modal opening', () => validateModalRects(modalCfg, { ...modalMeta, opening: false }), /modal|opening/i);
    rejects('missing modal trigger', () => validateModalRects(modalCfg, { ...modalMeta, triggerRect: undefined }), /modal|trigger/i);
    rejects('modal panel outside stage', () => validateModalRects(modalCfg, {
      ...modalMeta, modalRect: stageRect(120, 24, 110, 56),
    }), /modal|rect|bounds/i);
    const lens={persistentPlate:true,aperture:2.7,focusKnee:.7,focusRowAlign:.82,
      emphasis,lesson:{angle:[1,30,118,142],band:[20,30,110,135],
        notes:[{metric:'tiltRxDeg',label:'Tilt',beats:[1,10,30,40]}]}};
    validateLesson(lens);
    rejects('overlapping notes',()=>validateLesson({...lens,lesson:{notes:[...lens.lesson.notes,...lens.lesson.notes]}}),/Overlapping/);
    rejects('unavailable readout',()=>validateLesson({lesson:{notes:[{...lens.lesson.notes[0],metric:'liftedZ'}]}}),/measurement/);
    rejects('section without lift',()=>validateLesson({lesson:{section:[0,20,90,140]}}),/lifted/);
    rejects('unordered guide',()=>validateLesson({lesson:{iris:[0,30,28,89]}}),/beats/);
    const guide={lesson:true};
    assert.deepEqual(resolveLens(lens,0,guide),resolveLens(lens,143,guide));
    assert.equal(resolveLens(lens,0,guide).camera.tiltRxDeg,0);
    assert.deepEqual(resolveLens(lens,40).emphasis,{...emphasis,angle:117,width:.34,strength:.73,softness:.91});
    assert.equal(resolveLens(lens,56,{controls:{shine:0}}).emphasis.strength,0);
    const level=resolveLens({...lens,keyLight:.7},56,{straight:true});
    assert.equal(level.keyLight,0);
    assert.equal(level.emphasis.strength,0);
    const opts=path.join(dir,'options.json');
    const study={title:'Study',id:'shot',persistentPlate:true,keyLight:.5,pointer:{fadeOut:[63,71]},
      move:{name:'Push',travel:[.05,.01,.22],beats:[2,80,110,143]},
      lesson:{notes:[{label:'Follow',metric:'cursor.uv',beats:[1,10,30,40]}]}};
    const parse=updates=>{
      writeFileSync(opts,JSON.stringify({title:'Study',version:'v1',themes:['dark'],shots:[{...study,...updates}]}));
      return load(opts);
    };
    parse({});
    const slab={persistentPlate:false,surfaceLift:true,elevatedZ:.15,thickness:.02};
    parse({...slab,wallSampleUV:[.5,.03]});
    rejects('wall sample without a slab',()=>parse({wallSampleUV:[.5,.5]}),/Wall sample/);
    for(const uv of [null,42,[-.1,0],[0,1.1],[0],[0,.5,1],['0',.5]])
      rejects('invalid wall sample '+JSON.stringify(uv),()=>parse({...slab,wallSampleUV:uv}),/Wall sample/);
    rejects('light outside range',()=>parse({keyLight:1.1}),/Key light/);
    rejects('pointer fades before release',()=>parse({pointer:{fadeOut:[50,56]}}),/Fade the pointer/);
    rejects('live coordinates need a pointer',()=>parse({pointer:false}),/measurement/);
    const pointerAt=f=>timeline(f,study,{...meta,heroSharpRects:{control:rect}});
    assert.equal(pointerAt(56).cursor.alpha,1);
    assert.equal(pointerAt(67).cursor.alpha,.5);
    assert.equal(pointerAt(71).cursor.alpha,0);
    for (const cursor of ['auto','arrow','hand']) {
      const pointer={...study.pointer,cursor};
      parse({pointer});
      const shape=f=>timeline(f,{...study,pointer},{...meta,heroSharpRects:{control:rect}}).cursor.hand;
      if(cursor!=='auto')for(const f of [12,26,46,56,70])assert.equal(shape(f),Number(cursor==='hand'));
    }
    passed.push('a fixed cursor keeps its shape across hover boundaries');
    rejects('unknown cursor',()=>parse({pointer:{cursor:'other'}}),/cursor/);
    assert.notEqual(readout('cursor.uv',{ev:pointerAt(23)}),readout('cursor.uv',{ev:pointerAt(56)}));
    assert.equal(readout('tiltRxDeg',{cfg:{camera:{tiltRxDeg:-.0001}}}),'0.0°');
    passed.push('fixed text exposure, live pointer readout and optically neutral comparison');
    const atFocus=resolveLens(lens,56,guide), ev=timeline(56,atFocus,meta);
    const m=computeShotMatrices(atFocus,meta,ev);
    for(const radius of [-.1,.1])for(const [u,v] of focusContour(m,atFocus,ev,radius)){
      const z=computeEffectiveCamZ(m.mv,(u-.5)*3,(.5-v)*2,0,m.focusRowAlign,m.focusLocalX);
      assert(Math.abs(computeAbsCoC(z,m.focusCamZ,lens.aperture,lens.focusKnee)-.1)<1e-6);
    }
    passed.push('both guide rails lie on the requested blur contour');

    const face={x:.3,y:.3,w:.4,h:.4,plane:'elevated'};
    const panel={...meta,anchors:{face}};
    const lift={...cfg,pointer:false,focusChecks:[{frame:80,anchors:['face']}]};
    const limits=zoomLimits(lift,panel,engine);
    for(let i=0;i<=100;i++)for(const elevatedZ of [0,.17,.35]){
      const shot=resolveLens(lift,80,{zoomLimits:limits,controls:{angle:i/100,zoom:5,elevatedZ}});
      for(const [x,y] of engine.projectRectUV(shot,panel,80,face)){
        assert(Math.min(x,y,1-x,1-y)>.02,'Clipped surface after changing lift and zoom');
      }
    }
    passed.push('interactive angle, zoom and lift keep the checked face in view');
    const closeLens={pointer:false,zoom:2.59,focusChecks:lift.focusChecks};
    function tightLimit(extent){
      const fixed={...engine,projectRectUV:()=>[[(extent+1)/2,.5]]};
      return zoomLimits(closeLens,panel,fixed).at(-1);
    }
    assert.equal(tightLimit(.98),closeLens.zoom);
    assert(tightLimit(1.01)<closeLens.zoom);
    passed.push('a safe authored zoom survives the first control step without accepting a clipped frame');

    // Two separated groups of strokes on a shared baseline. The gap is
    // paper, but selecting either word alone must fail in both contrasts.
    const pin=data=>createHash('sha256').update(data).digest('hex');
    const recipeFile=path.join(dir,'recipe.json');
    const imported=(r,sha256)=>{
      const data=JSON.stringify(r);
      writeFileSync(recipeFile,data);
      return nativeLayers(dir,{path:'recipe.json',sha256:sha256??pin(data)},'test','dark');
    };
    for(const [paper,mark] of [[ink,white],[white,ink]]){
      const bytes=png(150,100,(x,y)=>y>=36 && y<58 && ((x>=20 && x<60)||(x>=69 && x<115)) &&
        x%8<4?mark:paper);
      writeFileSync(path.join(dir,'sample.png'),bytes);
      const first={path:'sample.png',rect:[10,20,150,100],sha256:pin(bytes),sample:3,deliveryMs:225};
      const second={...first,sample:5,deliveryMs:513.5};
      const recipe={schemaVersion:1,bundleIdentifier:'org.example.test',appearance:'dark',dpr:1,
        windowPixelDimensions:[200,200],parent:'first',frames:{first,second},
        heroSharpRects:{control:[15,32,107,31]},textInk:{rect:[20,36,95,22],pad:2},
        actions:[{id:'turn',timed:true,frames:['first','second'],offsets:[[0,0],[0,-2]]}]};
      const files=imported(recipe);
      const data=JSON.parse(files.get('meta.json'));
      assert.deepEqual(data.actions[0].timesMs,[0,288.5]);
      assert.deepEqual(data.actions[0].offsets[1],[0,-.02]);
      assert.deepEqual(files.get('parent.png'),bytes);
      writeFileSync(path.join(dir,'parent.png'),files.get('parent.png'));
      validateTextRect(lens,data);
      assert.deepEqual(textPaint(dir,data),{paper,ink:mark});
      for(const rect of [[20,36,40,22],[69,36,46,22]]){
        const partial=imported({...recipe,textInk:{rect,pad:2}});
        assert.throws(()=>textPaint(dir,JSON.parse(partial.get('meta.json'))),/complete phrase/);
      }
      assert.throws(()=>imported(recipe,'f'.repeat(64)),/SHA-256/);
      assert.throws(()=>imported({...recipe,actions:[...recipe.actions,...recipe.actions]}),/duplicate/);
      assert.throws(()=>imported({...recipe,frames:{first,second:{...second,sample:1}}}),/receipt/);
      assert.throws(()=>imported({...recipe,frames:{first,second:{...second,deliveryMs:225}}}),/receipt/);
      assert.throws(()=>imported({...recipe,frames:{first,second:{...second,rect:[11,20,150,100]}}}),/Changed window/);
      const face={...recipe,lift:{rect:[10,20,120,60],sample:[4,2],radius:4,isolate:true},
        ink:{rect:[18,34,100,26],paper:[15,40],mark:[20,42],plane:'elevated'}};
      const layers=imported(face);
      const local=JSON.parse(layers.get('meta.json')).faceInk[0];
      assert.equal(local.rect.x,8/120);
      assert.equal(local.rect.h,26/60);
      assert.deepEqual(local.samples,[5.5/120,20.5/60,10.5/120,22.5/60]);
      assert.throws(()=>imported({...face,ink:{...face.ink,paper:[0,0]}}),/ink samples/);
      assert.throws(()=>imported({...face,ink:{...face.ink,rect:[0,5,20,20]}}),/outside/);
      assert.throws(()=>imported({...face,lift:undefined}),/measured plane/);
      const press={frame:'first',rect:[15,32,107,31]};
      const measured={...recipe,press,ink:{rect:press.rect,paper:[15,40],mark:[24,42]}};
      const reused=imported(measured);
      assert(!reused.has('control-press.png'));
      assert.deepEqual(JSON.parse(reused.get('meta.json')).controlPress,{rect:data.heroSharpRects.control});
      for(const r of [{...recipe,press},{...measured,press:{...press,frame:'second'}}]){
        const patch=imported(r);
        assert(patch.has('control-press.png'));
        assert.equal(JSON.parse(patch.get('meta.json')).controlPress.file,'control-press.png');
      }
      assert.throws(()=>imported({...measured,press:{...press,frame:'unknown'}}),/Unknown native exposure/);
      imported(recipe);
      parse({capture:{source:{standard:'native-crops',path:'recipe.json',sha256:pin(JSON.stringify(recipe))}}});
      const log=execFileSync(process.execPath,[cli,'capture','--spec',opts],{encoding:'utf8',
        env:{...process.env,MACROFRAME_PLAYWRIGHT:path.join(dir,'no-dependency')}});
      assert.match(log,/Captured or imported 1 scenes/);
      writeFileSync(path.join(dir,'sample.png'),Buffer.concat([bytes,Buffer.from([1])]));
      assert.throws(()=>imported(recipe),/SHA-256/);
    }
    passed.push('full phrase on both papers, split words rejected on either side',
      'native import pins, crop registration, delivery times and action identity',
      'measured ink registration on a cut-out face',
      'press geometry reuses a measured parent but keeps separate press exposures',
      'native-only CLI capture without a browser dependency');

    // ---- strict schema, presets, timing, and diagnostics ----
    // 1. Unknown-key rejection (root, shot typo framingCenterUv, pointer, commit, capture)
    const writeSpec = data => {
      writeFileSync(opts, JSON.stringify({ title: 'Study', version: 'v1', themes: ['dark'], shots: [study], ...data }));
      return load(opts);
    };
    rejects('unknown root key', () => writeSpec({ extraRootKey: true }), /Unknown root property "extraRootKey"/);
    rejects('unknown shot key typo framingCenterUv', () => parse({ framingCenterUv: [0.5, 0.5] }), /Unknown shot property "framingCenterUv" in shot "shot"/);
    rejects('unknown pointer key', () => parse({ pointer: { keepVisible: true } }), /Unknown shot\.pointer.*property "keepVisible"/);
    rejects('unknown commit key', () => parse({ commit: { beats: [60, 120], bogus: 1 } }), /Unknown shot\.commit.*property "bogus"/);
    rejects('unknown capture key', () => writeSpec({ capture: { badCap: 1 } }), /Unknown capture property "badCap"/);

    // 2. Preset & cameraPreset expansion + explicit overrides
    const expandedControl = applyShotPreset({ id: 'p1', title: 'P1', preset: 'control-commit' });
    assert.equal(expandedControl.preset, 'control-commit');
    assert.equal(expandedControl.persistentPlate, true);
    assert.deepEqual(expandedControl.camera, CAMERA_PRESETS['hero-right'].camera);
    assert.deepEqual(expandedControl.commit, SHOT_PRESETS['control-commit'].commit);
    const overridden = applyShotPreset({
      id: 'p2', title: 'P2', preset: 'control-commit', cameraPreset: 'hero-left',
      pointer: false, move: { name: 'Custom' }, camera: { tiltRxDeg: -40 }, surfaceLift: true,
    });
    assert.equal(overridden.pointer, false);
    assert.equal(overridden.preset, 'control-commit');
    assert.equal(overridden.cameraPreset, 'hero-left');
    assert.equal(overridden.move.name, 'Custom');
    assert.deepEqual(overridden.move.beats, SHOT_PRESETS['control-commit'].move.beats);
    assert.equal(overridden.camera.tiltRxDeg, -40);
    assert.equal(overridden.camera.tableSpinDeg, CAMERA_PRESETS['hero-left'].camera.tableSpinDeg);
    assert.equal(overridden.surfaceLift, true);
    assert.equal(overridden.persistentPlate, undefined);
    const boolPtr = applyShotPreset({ id: 'p3', title: 'P3', preset: 'control-commit', pointer: true });
    assert.deepEqual(boolPtr.pointer, SHOT_PRESETS['control-commit'].pointer);
    rejects('unknown shot preset', () => applyShotPreset({ id: 'bad', title: 'Bad', preset: 'nope' }), /Unknown shot preset/);
    rejects('unknown camera preset', () => applyShotPreset({ id: 'bad', title: 'Bad', cameraPreset: 'nope' }), /Unknown camera preset/);
    const presetSpec = writeSpec({
      shots: [{ id: 'p-load', title: 'Preset Load', preset: 'control-commit', cameraPreset: 'hero-left', move: { name: 'Push' } }],
    });
    assert.equal(presetSpec.shots[0].camera.tableSpinDeg, CAMERA_PRESETS['hero-left'].camera.tableSpinDeg);
    assert.equal(presetSpec.shots[0].move.name, 'Push');
    passed.push('preset & cameraPreset expansion and explicit overrides');

    // 3. shot.framingCenterUV overrides meta.framingCenterUV
    const fcMeta = { windowRect: { x: 0, y: 0, w: 1, h: 1 }, framingCenterUV: [0.2, 0.2], stage: { width: 200, height: 100 } };
    const fcShot = { id: 'fc', title: 'FC', persistentPlate: true, framingCenterUV: [0.8, 0.7], move: { name: 'Push', travel: [0, 0, 0.5], beats: [0, 50, 100, 143] } };
    const fcEv = timeline(0, fcShot, fcMeta);
    assert.deepEqual(fcEv.focusA.uv, [0.8, 0.7]);
    const fcMats = computeShotMatrices(fcShot, fcMeta, fcEv);
    const fcDefaultMats = computeShotMatrices({ ...fcShot, framingCenterUV: undefined }, fcMeta, timeline(0, { ...fcShot, framingCenterUV: undefined }, fcMeta));
    assert.notDeepEqual(Array.from(fcMats.mv), Array.from(fcDefaultMats.mv));
    const fcAudit = engine.auditShotSharpness(fcShot, fcMeta, 96);
    assert.deepEqual(fcAudit.focusCenterUV, [0.8, 0.7]);
    passed.push('shot.framingCenterUV overrides meta.framingCenterUV');

    // 4. Custom pointer.approach / press / exit / fadeIn timing
    const customPtr = {
      approach: [10, 40], press: [42, 48, 50, 56], exit: [60, 100], fadeIn: [12, 22], fadeOut: [82, 98],
    };
    parse({ pointer: customPtr, lesson: undefined });
    const cpAt = f => timeline(f, { ...study, pointer: customPtr }, { ...meta, heroSharpRects: { control: rect } });
    assert.equal(cpAt(12).cursor.alpha, 0);
    assert.equal(cpAt(22).cursor.alpha, 1);
    assert.equal(cpAt(48).press, 1);
    assert.equal(cpAt(56).press, 0);
    assert.equal(cpAt(50).cursor.alpha, 1);
    assert.ok(cpAt(90).cursor.alpha > 0 && cpAt(90).cursor.alpha < 1);
    assert.equal(cpAt(98).cursor.alpha, 0);
    rejects('misordered pointer timing', () => parse({ pointer: { approach: [10, 50], press: [48, 52, 54, 58] }, lesson: undefined }), /pointer timing order/);
    passed.push('custom pointer approach, press, exit, and fadeIn timing');

    // 5. commit.returnFade
    const rfShot = { ...study, pointer: false, lesson: undefined, commit: { beats: [60, 126], returnFade: 14 } };
    parse({ pointer: false, lesson: undefined, commit: rfShot.commit });
    const rfAt = f => timeline(f, rfShot, meta).commitProgress;
    assert.equal(rfAt(0), 0);
    assert.equal(rfAt(59.75), 0);
    assert.equal(rfAt(60), 1);
    assert.equal(rfAt(126), 1);
    assert.ok(rfAt(133) > 0 && rfAt(133) < 1);
    assert.equal(rfAt(140), 0);
    assert.equal(rfAt(143), 0);
    rejects('commit.returnFade overflows 143', () => parse({ pointer: false, lesson: undefined, commit: { beats: [60, 130], returnFade: 14 } }), /returnFade/);
    rejects('commit.returnFade too large', () => parse({ pointer: false, lesson: undefined, commit: { beats: [60, 100], returnFade: 41 } }), /returnFade/);
    passed.push('commit.returnFade crisp onset, hold, smooth return and loop parity');

    // 6. durationSec validation
    parse({ durationSec: 2 });
    parse({ durationSec: 15 });
    rejects('durationSec below 2', () => parse({ durationSec: 1.5 }), /durationSec/);
    rejects('durationSec above 15', () => parse({ durationSec: 16 }), /durationSec/);

    // 7. Edge-named framing and clearance diagnostics
    parent(() => white);
    rejects('framing error names failing edge', () => framing(dense, form, {
      projectRectUV: (c, m, f, r) => projection(c, m, f, f === 53.25 && r === form.windowRect ? { ...r, x: 0.2 } : r),
    }), /\bleft\b.*margin=/);
    rejects('cursor source clearance names edge and pt', () => check(f => {
      const ev = evaluateTimeline(f);
      if (f === 21.25) ev.cursor.bounds.x = 0.96;
      return ev;
    }), /\bright\b.*pt/);
    rejects('cursor projected clearance names edge and px', () => check(f => {
      const ev = evaluateTimeline(f);
      if (f === 21.25) ev.cursor.alpha = 1;
      return ev;
    }, meta, (c, m, f, r) => projection(c, m, f, f === 21.25 ? { ...r, y: 2 / 810 } : r)), /\btop\b.*px/);
    passed.push('edge-named framing and clearance diagnostics');

    return passed;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
