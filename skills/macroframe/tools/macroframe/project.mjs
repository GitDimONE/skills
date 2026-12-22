import assert from 'node:assert/strict';
import {join,dirname,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {validateShot,validatePaint,validatePaintLiterals} from './validate.mjs';
import {redactions, options} from './capture.mjs';
import {cameraFamily} from './framing.mjs';
import {nativeLayers} from './native-import.mjs';
import {applyShotPreset} from './presets.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const slug=/^[a-zA-Z0-9][\w.-]*$/;
const read=file=>readFileSync(file,'utf8');
const json=x=>JSON.stringify(x,null,2)+'\n';
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');

export function validateEmphasis(emphasis) {
  if (emphasis === undefined) return;
  assert(emphasis && typeof emphasis === 'object' && !Array.isArray(emphasis) &&
    ['beacon','text-sweep'].includes(emphasis.mode), 'Invalid emphasis mode');
  const sweep = emphasis.mode === 'text-sweep';
  const controls={angle:[115,125],width:[.12,.85],strength:[0,1],softness:[.1,1]};
  assert(Object.keys(emphasis).every(k=>k==='mode' || k==='beats' || (sweep && Object.hasOwn(controls,k))),
    'Unexpected emphasis property');
  for(const [name,[lo,hi]] of Object.entries(controls))if(Object.hasOwn(emphasis,name)){
    const v=emphasis[name];
    assert(Number.isFinite(v) && v>=lo && v<=hi,'Invalid emphasis '+name);
  }
  if (sweep || emphasis.beats) {
    const b=emphasis.beats;
    assert(Array.isArray(b) && b.length===4 &&
      b.every((v,i)=>Number.isFinite(v) && v>=0 && v<=143 && (!i || v>b[i-1])),
    'Invalid '+emphasis.mode+' beats: expected start < full < release < off within frames 0–143');
  }
}

export function validateModal(modal) {
  if (modal === undefined) return;
  assert(modal && typeof modal === 'object' && !Array.isArray(modal) &&
    Object.keys(modal).every(k=>['trigger','enter','exit','scale','offsetY','commit'].includes(k)),
    'Invalid modal configuration');
  if(modal.commit!==undefined)assert(['blend','cut'].includes(modal.commit),'Invalid modal commit');
  for(const key of ['trigger','enter','exit']){
    const beats=modal[key];
    assert(Array.isArray(beats) && beats.length===(key==='trigger'?4:2) &&
      beats.every((v,i)=>Number.isFinite(v) && v>=0 && v<=143 && (!i || v>beats[i-1])),
      'Invalid modal '+key+' beats');
  }
  assert(modal.trigger[1]<=modal.enter[0] && modal.trigger[3]<=modal.enter[1] &&
    modal.enter[1]<modal.exit[0] && modal.exit[1]<143, 'Invalid modal timing');
  assert(Number.isFinite(modal.scale) && modal.scale>0 && modal.scale<=1 &&
    Number.isFinite(modal.offsetY),'Invalid modal transform');
}

// The same four-beat envelope drives the lens, guides and captions. Both
// ends are clear so an annotated study can loop as well as the bare shot.
const ordered=(a,n)=>Array.isArray(a) && a.length===n && a.every((v,i)=>
  Number.isFinite(v) && v>=0 && v<=143 && (!i || v>a[i-1]));
const fields=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(k=>keys.includes(k));
const label=(value,max)=>typeof value==='string' && value.trim().length && value.length<=max &&
  !/[\x00-\x1f]/.test(value);

export function validateLesson(shot) {
  const l=shot.lesson;
  if(l===undefined)return;
  const ramps=['angle','iris','band','path','section'];
  assert(fields(l,[...ramps,'notes','lockup','radius','tone']) && Object.keys(l).length,
    'Unexpected or empty lesson');
  for(const key of ramps)if(Object.hasOwn(l,key))assert(ordered(l[key],4),'Invalid lesson '+key+' beats');
  if(l.path)assert(shot.pointer,'A path guide needs a pointer');
  if(l.section)assert(shot.surfaceLift,'A section guide needs a lifted surface');
  if(l.radius!==undefined)assert(l.band && Number.isFinite(l.radius) && l.radius>0 && l.radius<1,
    'Band radius must be a fraction between zero and one');
  if(l.tone!==undefined)assert(['light','dark'].includes(l.tone),'Invalid lesson tone');
  const available={
    'pointer.hotspot':shot.pointer,'cursor.uv':shot.pointer,focusTrack:shot.focusTrack,tiltRxDeg:true,aperture:true,
    elevatedZ:shot.surfaceLift,liftedZ:shot.surfaceLift,'modal.scale':shot.modal,zoom:true,focusRowAlign:true,
    'text-sweep':shot.emphasis?.mode==='text-sweep',beacon:shot.emphasis?.mode==='beacon',
  };
  if(l.notes!==undefined){
    assert(Array.isArray(l.notes) && l.notes.length,'Expected lesson notes');
    const used=new Map();
    for(const n of l.notes){
      assert(fields(n,['metric','label','corner','beats','veil']) && label(n.label,26) &&
        typeof n.metric==='string' && Object.hasOwn(available,n.metric) && available[n.metric],
        'Use an available lesson measurement and a short label');
      const corner=n.corner??'nw';
      assert(['nw','ne','se','sw'].includes(corner) && (n.veil===undefined || typeof n.veil==='boolean')
        && ordered(n.beats,4),'Invalid lesson note settings');
      const spans=used.get(corner)??[];
      assert(spans.every(([a,,,d])=>n.beats[3]<=a || n.beats[0]>=d),'Overlapping lesson notes');
      used.set(corner,[...spans,n.beats]);
    }
  }
  if(l.lockup!==undefined)assert(fields(l.lockup,['title','beats']) && ordered(l.lockup.beats,4) &&
    label(l.lockup.title,18),'Expected lockup title and beats');
  assert(ramps.some(k=>l[k]) || l.notes || l.lockup,'Add a guide or lens ramp to the lesson');
}

const ROOT_KEYS = ['$schema','title','version','themes','lightTheme','strictFocus','forbidden','capture','shots'];
const SHOT_KEYS = [
  'id','title','summary','preset','cameraPreset','cameraGroup','durationSec','labels','capture','move','camera',
  'zoom','standoff','framingOffsetUV','framingCenterUV','lesson','referenceWidth','extendEdges','keyLight','reflection',
  'thickness','recess','wallSampleUV','cues','focusTrack','subject','focusChecks','pointer','surfaceLift',
  'persistentPlate','elevatedZ','rayCompensateLift','parentDepthBias','liftBeats','frames','canvasModule','canvasMotion',
  'sequences','commit','activeFrames','aperture','panelAperture','focusKnee','maxBlurPx','focusRowAlign',
  'focusStart','focusEnd','focusStartPlane','displayCornerRadiusPx','faceRadiusPx','controlRadiusPx','modal',
  'emphasis','beaconStrengthDark','beaconStrengthLight','shadowScaleDark','shadowScaleLight','darkRimTop',
  'darkRimLeft','lightRimTop','lightRimLeft','lightRimBottomDark','press',
];
const CAMERA_KEYS = ['tiltRxDeg','tableSpinDeg','camRollDeg'];
const MOVE_KEYS = ['name','travel','beats'];
const POINTER_KEYS = ['trigger','approach','press','exit','fadeIn','fadeOut','size','cursor','insetPx','hotspot','from','to'];
const COMMIT_KEYS = ['beats','returnFade','action','index'];
const CANVAS_MOTION_KEYS = ['yaw','pitch'];
const SEQUENCE_KEYS = ['alpha','beats','startFrame','rewind','periodMs','constantRate','panel','followCommit','rest','splitOffsetUV'];
const FOCUS_CHECK_KEYS = ['frame','anchors'];
const CAPTURE_KEYS = [
  'source','stage','liveCanvas','windowRect','triggerRect','modalRect','panelRect','bedRect',
  'foreground','bed','setup','before','after','opening','anchors','heroSharpRects','actions',
  'themes','timeoutMs','framingCenterUV','query','colorScheme','semantics',
];
const SOURCE_NATIVE_KEYS = ['standard','path','sha256'];
const SOURCE_DOM_KEYS = ['sha256','env','path','replacements','redactions','standard','assets'];
const PINNED_FILE_KEYS = ['sha256','env','path'];
const STAGE_KEYS = ['width','height'];
const FOREGROUND_KEYS = ['selector','alpha','steps','opacity'];
const BED_KEYS = ['color','hide','steps','restore'];
const ACTION_KEYS = ['id','selector','intervalMs','before','frames'];
const STEP_KEYS = ['op','selector','key','ms','css','name','state','value'];
const LOCATOR_KEYS = ['selector','plane','radius'];

function checkKeys(obj, allowed, where) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const key of Object.keys(obj)) {
    assert(allowed.includes(key), `Unknown ${where} property "${key}"`);
  }
}

function checkSteps(list, where) {
  if (!Array.isArray(list)) return;
  for (const step of list) checkKeys(step, STEP_KEYS, `${where} step`);
}

function checkLocator(loc, where) {
  if (loc && typeof loc === 'object' && !Array.isArray(loc)) checkKeys(loc, LOCATOR_KEYS, where);
}

function checkCaptureKeys(cap, where) {
  if (!cap || typeof cap !== 'object' || Array.isArray(cap)) return;
  checkKeys(cap, CAPTURE_KEYS, where);
  if (cap.source && typeof cap.source === 'object' && !Array.isArray(cap.source)) {
    const isNative = cap.source.standard === 'native-crops';
    checkKeys(cap.source, isNative ? SOURCE_NATIVE_KEYS : SOURCE_DOM_KEYS, `${where}.source`);
    if (!isNative && cap.source.redactions) checkKeys(cap.source.redactions, PINNED_FILE_KEYS, `${where}.source.redactions`);
    if (!isNative && cap.source.assets && typeof cap.source.assets === 'object') {
      for (const [k, v] of Object.entries(cap.source.assets)) checkKeys(v, PINNED_FILE_KEYS, `${where}.source.assets.${k}`);
    }
  }
  if (cap.stage) checkKeys(cap.stage, STAGE_KEYS, `${where}.stage`);
  if (cap.foreground) {
    checkKeys(cap.foreground, FOREGROUND_KEYS, `${where}.foreground`);
    checkSteps(cap.foreground.steps, `${where}.foreground.steps`);
  }
  if (cap.bed && typeof cap.bed === 'object') {
    checkKeys(cap.bed, BED_KEYS, `${where}.bed`);
    checkLocator(cap.bed.hide, `${where}.bed.hide`);
    checkSteps(cap.bed.steps, `${where}.bed.steps`);
    checkSteps(cap.bed.restore, `${where}.bed.restore`);
  }
  for (const locKey of ['windowRect','triggerRect','modalRect','panelRect','bedRect']) {
    checkLocator(cap[locKey], `${where}.${locKey}`);
  }
  for (const mapKey of ['anchors','heroSharpRects']) {
    if (cap[mapKey] && typeof cap[mapKey] === 'object') {
      for (const [k, v] of Object.entries(cap[mapKey])) checkLocator(v, `${where}.${mapKey}.${k}`);
    }
  }
  for (const stepKey of ['setup','before','after','opening']) checkSteps(cap[stepKey], `${where}.${stepKey}`);
  if (Array.isArray(cap.actions)) {
    for (const action of cap.actions) {
      checkKeys(action, ACTION_KEYS, `${where}.actions[]`);
      checkSteps(action?.before, `${where}.actions[].before`);
      if (Array.isArray(action?.frames)) {
        for (const frame of action.frames) checkSteps(frame, `${where}.actions[].frames[]`);
      }
    }
  }
  if (cap.themes && typeof cap.themes === 'object') {
    for (const [t, v] of Object.entries(cap.themes)) checkCaptureKeys(v, `${where}.themes.${t}`);
  }
}

export function load(file) {
  const spec=JSON.parse(read(file));
  checkKeys(spec, ROOT_KEYS, 'root');
  checkCaptureKeys(spec.capture, 'capture');
  const {title,version,themes}=spec;
  assert(Array.isArray(spec.shots),'Expected shots array');
  assert(typeof title==='string' && title && version && slug.test(version),'Missing title or version');
  assert(Array.isArray(themes),'Expected themes array');
  for(const raw of spec.shots){
    const label=raw?.id ? ` in shot "${raw.id}"` : '';
    assert(raw && typeof raw==='object' && !Array.isArray(raw),'Expected shot object');
    for(const key of Object.keys(raw)){
      assert(SHOT_KEYS.includes(key),`Unknown shot property "${key}"${label}`);
    }
    if(raw.camera)checkKeys(raw.camera,CAMERA_KEYS,`shot.camera${label}`);
    if(raw.move)checkKeys(raw.move,MOVE_KEYS,`shot.move${label}`);
    if(raw.pointer && typeof raw.pointer==='object')checkKeys(raw.pointer,POINTER_KEYS,`shot.pointer${label}`);
    if(raw.commit)checkKeys(raw.commit,COMMIT_KEYS,`shot.commit${label}`);
    if(raw.canvasMotion)checkKeys(raw.canvasMotion,CANVAS_MOTION_KEYS,`shot.canvasMotion${label}`);
    if(raw.sequences && typeof raw.sequences==='object'){
      for(const [k,v] of Object.entries(raw.sequences))checkKeys(v,SEQUENCE_KEYS,`shot.sequences.${k}${label}`);
    }
    if(Array.isArray(raw.focusChecks)){
      for(const fc of raw.focusChecks)checkKeys(fc,FOCUS_CHECK_KEYS,`shot.focusChecks[]${label}`);
    }
    checkCaptureKeys(raw.capture,`shot.capture${label}`);
  }
  const shots=spec.shots.map(applyShotPreset);
  for(const list of [themes,shots.map(s=>s.id)])assert(list.length && list.every(s=>typeof s==='string'&&slug.test(s)) &&
    new Set(list).size===list.length,'Expected unique, path-safe names');
  assert(!spec.lightTheme || themes.includes(spec.lightTheme),'Unknown light theme');
  for(const shot of shots){
    assert(shot.subject===undefined || shot.subject==='dense-form','Unknown subject');
    if(shot.durationSec!==undefined)assert(Number.isFinite(shot.durationSec) && shot.durationSec>=2 && shot.durationSec<=15,
      'Invalid durationSec: expected 2 to 15 seconds in shot "'+shot.id+'"');
    validateEmphasis(shot.emphasis);
    validateModal(shot.modal);
    validateLesson(shot);
    if(shot.focusChecks!==undefined)assert(Array.isArray(shot.focusChecks) && shot.focusChecks.length &&
      new Set(shot.focusChecks.map(c=>c.frame)).size===shot.focusChecks.length &&
      shot.focusChecks.every(({frame,anchors})=>Number.isFinite(frame) && frame>=0 && frame<=143 &&
        Array.isArray(anchors) && anchors.length && anchors.every(s=>typeof s==='string')),
      'Use distinct focus checks in the shot interval');
    if(shot.focusTrack!==undefined)assert(Array.isArray(shot.focusTrack) && shot.focusTrack.length>=2 &&
      shot.focusTrack.every(p=>Array.isArray(p) && p.length===2 && typeof p[1]==='string' && p[1]) &&
      ordered(shot.focusTrack.map(([f])=>f),shot.focusTrack.length) && shot.focusTrack[0][1]===shot.focusTrack.at(-1)[1],
      'Use an ordered, closed focus track');
    for(const key of ['extendEdges','reflection'])if(shot[key]!==undefined)
      assert(typeof shot[key]==='boolean','Invalid '+key+' switch');
    const p=shot.pointer && typeof shot.pointer==='object' ? shot.pointer : null;
    if(p?.cursor!==undefined)assert(['auto','arrow','hand'].includes(p.cursor),'Invalid cursor');
    const approach=p?.approach ?? [p?.trigger && shot.modal ? shot.modal.trigger[2] : 8, 46];
    const press=p?.press ?? [50, 56, 57, 63];
    const exit=p?.exit ?? [63, 95];
    if(p?.approach!==undefined)assert(ordered(p.approach,2),'Invalid pointer.approach: expected two ordered frames in 0..143');
    if(p?.press!==undefined)assert(ordered(p.press,4),'Invalid pointer.press: expected four ordered frames in 0..143');
    if(p?.exit!==undefined)assert(ordered(p.exit,2),'Invalid pointer.exit: expected two ordered frames in 0..143');
    if(p?.approach!==undefined || p?.press!==undefined || p?.exit!==undefined){
      assert(approach[0]<approach[1] && approach[1]<=press[0] && press[0]<press[1] && press[1]<press[2] &&
        press[2]<press[3] && press[3]<=exit[0] && exit[0]<exit[1] && exit[1]<=143,
        'Invalid pointer timing order: expected approach[0] < approach[1] <= press[0] < press[1] < press[2] < press[3] <= exit[0] < exit[1] <= 143');
    }
    if(p?.fadeIn!==undefined)assert(ordered(p.fadeIn,2),'Invalid pointer.fadeIn: expected two ordered frames in 0..143');
    if(p?.fadeOut!==undefined)assert(ordered(p.fadeOut,2) && p.fadeOut[0]>=press[3],
      'Fade the pointer after release with two ordered frames from '+press[3]+' to 143');
    if(shot.commit?.returnFade!==undefined){
      assert(Number.isFinite(shot.commit.returnFade) && shot.commit.returnFade>0 && shot.commit.returnFade<=40,
        'Invalid commit.returnFade: expected > 0 and <= 40');
      assert(Array.isArray(shot.commit.beats) && shot.commit.beats.length===2 &&
        ordered(shot.commit.beats,2) && shot.commit.beats[1]+shot.commit.returnFade<=143,
        'commit.returnFade requires 2-element ordered commit.beats with beats[1] + returnFade <= 143');
    }
    if(shot.keyLight!==undefined)assert(Number.isFinite(shot.keyLight) && shot.keyLight>=0 && shot.keyLight<=1,
      'Key light must be between zero and one');
    if(p?.hotspot!==undefined)assert(Array.isArray(p.hotspot) && p.hotspot.length===2 &&
      p.hotspot.every(n=>Number.isFinite(n) && n>0 && n<1),'Place the pointer hotspot inside the control');
    if(shot.referenceWidth!=null)assert(Number.isFinite(shot.referenceWidth) &&
      shot.referenceWidth>=320 && shot.referenceWidth<=7680,'Invalid optical reference width');
    if(shot.thickness!=null)assert(shot.surfaceLift && Number.isFinite(shot.thickness) &&
      shot.thickness>0 && shot.thickness<shot.elevatedZ,'Thickness needs a taller physical lift');
    if(shot.recess!=null)assert(Number.isFinite(shot.recess) && shot.recess>=0 &&
      shot.recess<=shot.thickness,'Recess must fit within the measured thickness');
    if(shot.wallSampleUV!==undefined)assert(shot.thickness>0 && Array.isArray(shot.wallSampleUV) &&
      shot.wallSampleUV.length===2 && shot.wallSampleUV.every(n=>Number.isFinite(n) && n>=0 && n<=1),
      'Wall sample needs thickness and two face coordinates from 0 to 1');
    if(p?.trigger!=null)assert(p.trigger===true && shot.modal?.trigger[0]>0 &&
      shot.modal.trigger[2]<approach[1],'The cursor needs a measured trigger before its arrival');
    if(shot.cues!==undefined)assert(ordered(shot.cues,3),'Use three ordered cue frames');
    if(p?.size!=null)assert(Number.isFinite(p.size) &&
      p.size>=0.5 && p.size<=4,'Invalid cursor size');
    assert(shot.title && shot.move?.name && shot.move.travel?.length===3 && shot.move.beats?.length===4,'Missing title or move: '+shot.id);
    assert(shot.move.travel.every(Number.isFinite) && shot.move.beats.every((v,i,a)=>Number.isFinite(v)&&v>=0&&v<=143&&(!i||v>a[i-1])),'Invalid camera beats');
    if(shot.labels)assert(Array.isArray(shot.labels) && shot.labels.length===3 &&
      shot.labels.every(s=>typeof s==='string' && s.trim()),'Expected three labels');
    if(shot.canvasModule)assert(/^\.?\/?[\w-]+\.js$/.test(shot.canvasModule)&&!shot.canvasModule.startsWith('/'),'Use a local canvas module');
  }
  function validateCapture(value) {
    if(!value || typeof value!=='object')return;
    if(value.op==='css')validatePaint(value.css);
    if(value.bed?.color)validatePaint(value.bed.color);
    for(const v of Object.values(value))validateCapture(v);
  }
  validateCapture(spec.capture);
  for(const shot of shots)validateCapture(shot.capture);
  return {...spec,shots};
}

export const paths=p=>[...Object.keys(p.assets),'macroframe-contract.json'];

export async function build(root,spec,write,sourceRoot=root){
  const engine=await import('./engine.mjs');
  const template=read(join(here,'player.html'));
  const release={title:spec.title,version:spec.version,colorSpace:'oklab',themes:spec.themes,lightTheme:spec.lightTheme,
    shots:spec.shots.map(({capture,...cfg},i)=>({index:String(i+1).padStart(2,'0'),...cfg}))};
  engine.configure(release);
  cameraFamily(release.shots,engine);
  const assets={}, checks={}, signatures=new Set();
  const engineFile='macroframe-engine.js';
  const runtime=read(join(here,'engine.mjs'));
  const lessonFile='macroframe-lesson.js';
  const modules=[[engineFile,runtime]];
  if(release.shots.some(s=>s.lesson))modules.push([lessonFile,read(join(here,'lesson.mjs'))]);
  const forbidden=new Set(spec.forbidden);
  for(const owner of [spec,...spec.shots]){
    const capture=owner.capture;
    for(const config of [capture,...Object.values(capture?.themes??{})]){
      for(const literal of Object.keys(await redactions(sourceRoot,config?.source)))forbidden.add(literal);
    }
  }
  const safe=text=>{
    const lower=text.toLowerCase();
    for(const secret of forbidden)assert(!lower.includes(secret.toLowerCase()),'Unsanitized text in release');
    assert(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(text),'External URL in release');
  };
  const add=rel=>{
    if(assets[rel])return;
    assert(rel.split('/').every(s=>slug.test(s)) && realpathSync(join(root,rel)).startsWith(realpathSync(root)+sep),'Unsafe asset '+rel);
    const bytes=readFileSync(join(root,rel));
    if(/\.(?:js|json)$/.test(rel))safe(bytes.toString());
    if(rel.endsWith('.js'))validatePaintLiterals(bytes.toString());
    assets[rel]=hash(bytes);
  };
  for(const [file,code] of modules){
    safe(code);
    validatePaintLiterals(code);
    assets[file]=hash(code);
  }
  for(const {id} of release.shots){
    const cfg=engine.SHOT_CONFIGS[id];
    if(cfg.canvasModule){
      const name=cfg.canvasModule.replace(/^\.\//,'');
      assert(![engineFile,lessonFile].includes(name),'Reserved canvas module name');
      const moduleBytes=readFileSync(join(sourceRoot,name));
      if(write && sourceRoot!==root)writeFileSync(join(root,name),moduleBytes);
      add(name);
      assert(assets[name]===hash(moduleBytes),'Stale canvas module — run build first');
    }
    let signature;
    for(const theme of spec.themes){
      const base='layers/'+id+'/'+theme+'/',dir=join(root,base);
      const {source}=options(spec,spec.shots.find(shot=>shot.id===id),theme);
      if(source?.standard==='native-crops'){
        const derived=nativeLayers(sourceRoot,source,id,theme);
        for(const [name,bytes] of derived){
          assert(bytes.equals(readFileSync(join(dir,name))),'Stale native layer '+base+name+' — run capture first');
        }
        assert(!existsSync(join(dir,'depth-mask.png')),'Unexpected depth mask in native bundle');
      }
      const meta=JSON.parse(read(join(dir,'meta.json')));
      if(cfg.emphasis?.mode==='text-sweep' && source!=='prebuilt')
        assert((meta.source?.standard==='native-crops')===(source?.standard==='native-crops'),'Wrong text provenance');
      assert(meta.shotId===id && meta.theme===theme,'Wrong capture '+base);
      const required=['parent.png','meta.json'];
      if(meta.flatCommit)required.push('state-commit.png');
      if(meta.seated)required.push('seated.png');
      if(meta.opening)required.push('opening.png');
      if(!cfg.persistentPlate)required.push('foreground.png','state-commit.png');
      if(meta.triggerRect && !cfg.persistentPlate && !cfg.surfaceLift)
        required.push('trigger-active.png','shadow-contact.png','shadow-diffuse.png');
      if(meta.controlPress?.file)required.push(meta.controlPress.file);
      for(const a of meta.actions??[]){
        assert(a.id && a.files.length && a.files.every(f=>/^actions\/[\w.-]+\.png$/.test(f)),'Invalid sequence');
        required.push(...a.files);
      }
      for(const file of required)add(base+file);
      try {
        const audit=validateShot(cfg,meta,engine,dir);
        assert(!signature || signature===audit.signature,'Track differs across themes');
        signature=audit.signature;
        const focus=engine.auditShotSharpness(cfg,meta,96);
        if(spec.strictFocus)assert(focus.sharpnessPass,'Focus outside limits '+JSON.stringify(focus));
        const focusChecks=cfg.focusChecks?.map(({frame})=>engine.auditShotSharpness(cfg,meta,frame));
        if(spec.strictFocus)for(const check of focusChecks??[]){
          assert(check.sharpnessPass,'Focus outside limits '+JSON.stringify(check));
        }
        checks[id+':'+theme]={...audit,focus,...(focusChecks && {focusChecks})};
      } catch(err){throw Error(base+err.message,{cause:err})}
    }
    assert(!signatures.has(signature),'Repeated camera track: '+id);
    signatures.add(signature);
  }
  const project={...release,assets,checks};
  const map=Object.fromEntries(paths(project).map(f=>[f,'./'+f]));
  const templateValues={title:escape(spec.title),version:escape(spec.version),map:json(map),
    buttons:release.shots.map(s=>'<button type="button" class="seg-btn" data-shot="'+s.id+'"><span class="seg-idx">'+escape(s.index)+'</span> '+escape(s.title)+'</button>').join('\n'),
    themes:spec.themes.map(t=>'<button type="button" class="seg-btn" data-theme-btn="'+t+'">'+escape(t[0].toUpperCase()+t.slice(1))+'</button>').join('\n')};
  const html=template.replace(/\{\{(\w+)\}\}/g,(_,k)=>templateValues[k]);
  // The player's visibility reset is structural and never fixture input.
  validatePaint(html.match(/<style>([\s\S]+?)<\/style>/)[1].replace('[hidden] { display: none !important }',''));
  validatePaintLiterals(html);
  safe(html);safe(json(project));
  project.digest=hash(html+json(project));
  for(const [name,body] of [...modules,['macroframe-contract.json',json(project)],['index.html',html]]){
    if(write)writeFileSync(join(root,name),body);
    else assert(hash(read(join(root,name)))===hash(body),'Stale '+name+' — run build first');
  }
  console.log(write?'Built':'Checked',Object.keys(checks).length,'scenes',signatures.size,'tracks',project.digest);
  return project;
}
