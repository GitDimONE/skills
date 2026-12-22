import {framing} from './framing.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

export function pngDimensions(buf) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

// Chromium screenshots use noninterlaced 8-bit RGB/RGBA. Unfilter only
// the scanlines needed to inspect the native pixels under the lifted surface.
export function readPngRegion(file, { x, y, w, h }) {
  const bytes = file.bytes ?? readFileSync(file.path);
  const channels = { 2: 3, 6: 4 }[bytes[25]];
  if (bytes[24] !== 8 || bytes[28] !== 0 || !channels) {
    throw new Error(`[CONTRACT] Unsupported screenshot format: ${file.path}`);
  }
  const chunks = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += 12 + length;
  }
  const stride = file.width * channels;
  const size = (stride + 1) * file.height;
  const data = inflateSync(Buffer.concat(chunks), { maxOutputLength: size });
  assert(data.length === size && x >= 0 && y >= 0 && x + w <= file.width && y + h <= file.height,
    'Invalid PNG scanlines or crop geometry');
  const region = Buffer.alloc(w * h * channels);
  let row = Buffer.alloc(stride);
  let previous = Buffer.alloc(stride);
  for (let j = 0; j < y + h; j++) {
    const start = j * (stride + 1);
    const filter = data[start];
    if (filter > 4) throw new Error(`[CONTRACT] Invalid PNG filter in ${file.path}`);
    for (let k = 0; k < stride; k++) {
      const a = k >= channels ? row[k - channels] : 0;
      const b = previous[k];
      const c = k >= channels ? previous[k - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      if (filter === 2) predictor = b;
      if (filter === 3) predictor = (a + b) >> 1;
      if (filter === 4) {
        const estimate = a + b - c;
        const da = Math.abs(estimate - a);
        const db = Math.abs(estimate - b);
        const dc = Math.abs(estimate - c);
        predictor = da <= db && da <= dc ? a : db <= dc ? b : c;
      }
      row[k] = data[start + 1 + k] + predictor;
    }
    if (j >= y) row.copy(region, (j - y) * w * channels, x * channels, (x + w) * channels);
    [row, previous] = [previous, row];
  }
  return { region, channels };
}

function pixelRect(rect, stage, inset = 0) {
  const x = Math.round(rect.x * stage.width * stage.dpr);
  const y = Math.round(rect.y * stage.height * stage.dpr);
  const right = Math.round((rect.x + rect.w) * stage.width * stage.dpr);
  const bottom = Math.round((rect.y + rect.h) * stage.height * stage.dpr);
  return { x: x + inset, y: y + inset, w: right - x - 2 * inset, h: bottom - y - 2 * inset };
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}


export function validatePaintLiterals(text) {
  assert(!/(?:#|%23)[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|lab|lch|color)\s*\(/i.test(text), 'Use OKLab paint');
}

// Scan complete declaration values (including nested var() fallbacks).
// Token boundaries keep custom property names like --blue distinct.
const namedPaint=new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey
darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite
gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue
lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid
mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff
peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver
skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext
linktext mark marktext selecteditem selecteditemtext visitedtext`.split(/\s+/));

function checkPaintTokens(value) {
  for(const token of value.toLowerCase().match(/[\w-]+/g)??[])
    assert(!namedPaint.has(token),'Named paint in CSS');
}

// Remove strings and URLs before splitting declarations. A quoted font
// name is not a paint, but an inline SVG can contain its own paint values.
function cssToken(token,unquotedUrl) {
  if(token.startsWith('/*'))return '';
  const value=(unquotedUrl??token.slice(1,-1)).trim();
  if(/^data:image\/svg\+xml[;,]/i.test(value)){
    const comma=value.indexOf(',');
    assert(comma>0,'Invalid inline SVG paint');
    const payload=decodeURIComponent(value.slice(comma+1));
    const svg=/;base64$/i.test(value.slice(0,comma)) ? Buffer.from(payload,'base64').toString('utf8') : payload;
    checkPaintSyntax(svg);
    checkPaintTokens(svg);
  }
  return ' ';
}

function checkPaintSyntax(css) {
  validatePaintLiterals(css);
  assert(!/\\|!\s*important\b|\b(?:device-cmyk|color-contrast|contrast-color)\s*\(|color-mix\((?!\s*in\s+oklab\b)/i.test(css),
    'Use unescaped OKLab paint without priority overrides');
}

export function validatePaint(text) {
  assert(!text.includes('\\'),'Use unescaped OKLab paint');
  const css=text.replace(/\/\*[\s\S]*?\*\/|"[^"]*"|'[^']*'|url\(([^"'()]*)\)/gi,cssToken);
  checkPaintSyntax(css);
  const values=css.includes(':') ? [...css.matchAll(/(?:^|[;{])\s*[\w-]+\s*:\s*([^;{}]+)/g)].map(m=>m[1]) : [css];
  values.forEach(checkPaintTokens);
}

export function validateParity(start, end, settled, reduced) {
  assert(start.length > 0 && start.equals(end), 'Loop seam mismatch');
  assert(settled.length > 0 && settled.equals(reduced), 'Reduced motion mismatch');
}

function png(dir,name) {
  const path=join(dir,name);
  const dims=pngDimensions(readFileSync(path));
  assert(dims, 'Invalid PNG '+name);
  return { path, ...dims };
}

function layers(cfg,meta,dir) {
  const {stage,windowRect,panelRect,bedRect}=meta;
  const parent=png(dir,'parent.png');
  for (const [enabled,name] of [[meta.opening,'opening.png'],[meta.flatCommit,'state-commit.png'],
    [meta.seated,'seated.png']]) {
    if (!enabled) continue;
    const plate=png(dir,name);
    assert(plate.width===parent.width && plate.height===parent.height,'Misaligned '+name);
  }
  assert(!meta.flatCommit || cfg.persistentPlate,'Expected a flat commit');
  assert(Boolean(meta.opening)===Boolean(cfg.activeFrames),'Pair capture.opening with activeFrames');
  if (meta.opening) {
    const [start,end]=cfg.activeFrames;
    assert(cfg.activeFrames.length===2 && 0<start && start<=96 && 96<end && end<=143,'Invalid activeFrames');
    assert(cfg.persistentPlate || cfg.surfaceLift,'Opening requires a plate or a lift');
    if(cfg.surfaceLift){
      const [lift,,seat]=cfg.liftBeats??[50,110,139];
      assert(start<=lift && seat<=end,'Opening overlaps a lift');
    }
  }
  assert(stage.dpr>0 && parent.width===stage.width*stage.dpr && parent.height===stage.height*stage.dpr,'Stage dimensions');
  if (meta.controlPress) assert(meta.controlPress.rect, 'Missing pressure patch measurement');
  for (const rect of [windowRect,panelRect,bedRect,meta.controlPress?.rect,
    ...Object.values(meta.heroSharpRects??{}),...(meta.actions??[]).map(a=>a.rect)].filter(Boolean)) {
    assert(rect.x>=0 && rect.y>=0 && rect.w>0 && rect.h>0 && rect.x+rect.w<=1.00001 && rect.y+rect.h<=1.00001,'Rectangle outside stage');
  }
  const actions=new Set();
  for(const action of meta.actions??[]){
    assert(!actions.has(action.id),'Duplicate action '+action.id);
    actions.add(action.id);
    if(action.timesMs){
      const a=action.timesMs;
      assert(a.length===action.files.length && a[0]===0 &&
        a.every((ms,i)=>Number.isFinite(ms) && (!i || ms>a[i-1])), 'Expected increasing action timestamps');
      assert(!cfg.sequences?.[action.id]?.beats, 'Use timestamps or a beat envelope, not both');
    }
    const seq = cfg.sequences?.[action.id];
    if (seq?.rewind) {
      const [start,end] = seq.rewind;
      assert(seq.rewind.length===2 && Number.isFinite(start) && Number.isFinite(end) &&
        start>(seq.startFrame ?? 58) && start<end && end<=143 && !seq.beats, 'Invalid action rewind');
    }
    if(action.offsets){
      assert(action.offsets.length===action.files.length && action.offsets.every(pair=>
        Array.isArray(pair) && pair.length===2 && pair.every(n=>Number.isFinite(n) && Math.abs(n)<=1)),
        'Invalid action registration');
    }
    const clip=pixelRect(action.rect,stage);
    for(const name of action.files){
      const image=png(dir,name);
      assert(image.width===clip.w && image.height===clip.h,'Misaligned action '+name);
    }
  }
  for(const id of Object.keys(cfg.sequences??{}))assert(actions.has(id),'Missing native action '+id);
  if (cfg.persistentPlate) {
    assert(!panelRect && !bedRect && !cfg.surfaceLift, 'Unexpected panel on flat plate');
    return;
  }
  assert(panelRect,'Missing panelRect');
  const p=pixelRect(panelRect,stage);
  for(const name of ['foreground.png','state-commit.png']) {
    if(!existsSync(join(dir,name)) && name==='state-commit.png')continue;
    const face=png(dir,name);
    assert(face.width===p.w && face.height===p.h,'Misaligned '+name);
    if(cfg.surfaceLift && !meta.alphaForeground && face.width>0){
      const {channels,region}=readPngRegion(face,{x:0,y:0,w:p.w,h:p.h});
      assert(channels===3 || !region.some((v,i)=>i%4===3 && v!==255),'Unexpected translucent face');
    }
  }
  if (!cfg.surfaceLift) return;
  assert(bedRect && !cfg.rayCompensateLift,'Missing physical bed');
  const bed=pixelRect(bedRect,stage);
  assert(Object.keys(p).every(k=>Math.abs(p[k]-bed[k])<=stage.dpr),'Misaligned bedRect');
  const inset = Math.ceil((meta.panelRadiusPx??0)*stage.dpr);
  const inner=pixelRect(bedRect,stage,Math.min(inset,Math.floor(Math.min(p.w,p.h)/3)));
  const {region,channels}=readPngRegion(parent,inner);
  assert(region.length && !region.some((v,i)=>v!==region[i%channels]),'Duplicate glyphs or paint inside bed');
  for(const a of meta.actions??[]) {
    const rect=pixelRect(a.rect,stage);
    if(cfg.sequences?.[a.id]?.panel)assert(Object.keys(p).every(k=>Math.abs(p[k]-rect[k])<=1),'Moving face misaligned');
    else assert(!overlaps(rect,bed),'Parent action crosses bed');
  }
}

// The control may also contain an icon or take up the full width of a row.
// Bound the padding by the measured text itself, in logical stage pixels.
export function validateTextRect(cfg,meta) {
  if (cfg.emphasis?.mode !== 'text-sweep') return;
  const angle=cfg.emphasis.angle??117;
  assert(Number.isFinite(angle) && angle>=115 && angle<=125,'Invalid text-sweep angle');
  const {stage,textInkRect:ink,textRect:box}=meta;
  const control=meta.heroSharpRects?.control;
  assert(stage && [stage.width,stage.height].every(n=>Number.isFinite(n)&&n>0),
    'Invalid text-sweep stage');
  for(const r of [ink,box,control]){
    assert(r && [r.x,r.y,r.w,r.h].every(Number.isFinite) && r.x>=0 && r.y>=0 &&
      r.w>0 && r.h>0 && r.x+r.w<=1.000001 && r.y+r.h<=1.000001,
    'Missing or invalid text-sweep bounds');
  }
  assert(['parent','elevated'].includes(box.plane) && box.plane===control.plane &&
    (ink.plane??box.plane)===box.plane, 'Mismatched text-sweep plane');
  const surface=box.plane==='elevated' ? meta.panelRect : null;
  if (box.plane==='elevated') assert(surface && !cfg.persistentPlate,'Missing elevated text surface');
  for (const [k,span,scale] of [['x','w',stage.width],['y','h',stage.height]]) {
    const before=(ink[k]-box[k])*scale;
    const after=(box[k]+box[span]-ink[k]-ink[span])*scale;
    assert(Math.min(before,after)>=-1e-5 && Math.max(before,after)<=2.00001 &&
      Math.abs(before-after)<0.01,'Unbalanced or excessive text-sweep padding');
    assert(ink[k]>=control[k]-1/scale && ink[k]+ink[span]<=control[k]+control[span]+1/scale,
      'Text range outside control');
    if(surface)assert(box[k]>=surface[k]-1e-6 && box[k]+box[span]<=surface[k]+surface[span]+1e-6,
      'Text-sweep box outside elevated surface');
  }
}

// Derive a matte from the measured type itself, never from the UI theme.
// The dominant paper and the distant 98th percentile of ink are stable
// through antialiasing. An isolated hot pixel cannot set the highlight.
export function textPaint(dir,meta) {
  const {file,rect,region,channels}=textSource(dir,meta);
  const colors=new Map();
  for(let i=0;i<region.length;i+=channels){
    const p=region.readUIntBE(i,3);
    colors.set(p,(colors.get(p)??0)+1);
  }
  const unpack=p=>[p>>16,(p>>8)&255,p&255];
  const ordered=[...colors].sort((a,b)=>b[1]-a[1]);
  const paper=unpack(ordered[0][0]);
  const diff=p=>unpack(p).reduce((a,v,i)=>a+(v-paper[i])**2,0);
  const distances=ordered.map(([p,n])=>[p,n,diff(p)]).sort((a,b)=>b[2]-a[2]);
  let needed=Math.max(2,Math.ceil(rect.w*rect.h*.02));
  const strongest=distances.find(([,n])=>(needed-=n)<=0);
  assert(strongest && strongest[2]>=900,'Text lacks contrast. Measure a full label on uniform paper');
  const ink=unpack(strongest[0]);
  // A tight crop can still split a phrase. Check for nearby strokes of the
  // same pigment, ignoring the larger gap to an icon or a separate label.
  if(meta.source?.standard==='native-crops'){
    const radius=Math.ceil(rect.h*.62);
    const x=Math.max(0,rect.x-radius);
    const w=Math.min(file.width,rect.x+rect.w+radius)-x;
    const strip=readPngRegion(file,{...rect,x,w});
    for(const side of [-1,1]){
      const start=side<0?0:rect.x+rect.w-x;
      const end=side<0?rect.x-x:w;
      const rows=new Set(),cols=new Set();
      for(let y=0;y<rect.h;y++)for(let u=start;u<end;u++){
        const i=(w*y+u)*strip.channels;
        if(ink.every((v,c)=>Math.abs(strip.region[i+c]-v)<26)){
          rows.add(y);cols.add(u);
        }
      }
      assert(rows.size<rect.h*.16 || cols.size<Math.max(2,rect.h*.04),
        'Nearby lettering outside the sweep. Measure the complete phrase or isolate the label');
    }
  }
  return {paper,ink};
}

export function validateModalRects(cfg,meta) {
  if (!cfg.modal) return;
  assert(cfg.persistentPlate && meta.opening,'Modal requires an opening and a persistent plate');
  const w=meta.windowRect;
  assert(w && w.x>=0 && w.y>=0 && w.x+w.w<=1.000001 && w.y+w.h<=1.000001,
    'Invalid modal window');
  for(const r of [meta.triggerRect,meta.modalRect]){
    assert(r && r.plane==='parent' && [r.x,r.y,r.w,r.h].every(Number.isFinite) &&
      r.w>0 && r.h>0 && r.x>=w.x-1e-6 && r.y>=w.y-1e-6 &&
      r.x+r.w<=w.x+w.w+1e-6 && r.y+r.h<=w.y+w.h+1e-6,'Invalid modal or trigger bounds');
  }
  if(meta.modalRadiusPx!=null)assert(Number.isFinite(meta.modalRadiusPx) &&
    meta.modalRadiusPx>=0,'Invalid modal radius');
}

export function validateModalActions(cfg,meta) {
  const {enter,exit}=cfg.modal;
  assert(meta.actions?.length===2 && meta.actions.every(a=>a.files.length===1 &&
    ['x','y','w','h'].every(k=>Math.abs(a.rect[k]-meta.windowRect[k])<1e-6)),
    'Modal requires selection and result images covering the window');
  const [highlight,commit]=meta.actions.map(a=>cfg.sequences?.[a.id]?.alpha);
  assert([highlight,commit].every(b=>Array.isArray(b) && b.length===2 && b.every(Number.isFinite))
    && enter[1]<=highlight[0] && highlight[0]<exit[0] && highlight[1]===commit[0]
    && exit[0]<=commit[0] && commit[0]<exit[1] && exit[1]<=commit[1] && commit[1]<143,
    'Modal actions must select, commit during dismissal and leave time to return');
  if(cfg.emphasis?.mode==='text-sweep'){
    const [start,,,off]=cfg.emphasis.beats;
    assert(start>=highlight[0] && off<=exit[0],'Text sweep must fit the open modal');
  }
}

// Changing the angle also changes the fit of the near edge. Solve for
// the largest usable focal length at each angle before shipping the
// player. This avoids both clipped cursors and frame-by-frame auto zoom.
export function zoomLimits(cfg,meta,engine) {
  const keep=cfg.pointer;
  if(!keep && !cfg.focusChecks?.length)return;
  const halfFov=engine.CAMERA_DEFAULTS.fovYDeg*Math.PI/360;
  return Array.from({length:21},(_,i)=>{
    const base=engine.resolveLens(cfg,0,{controls:{angle:i/20}});
    let extent=0;
    const measure=(lens,f,r)=>{
      for(const [x,y] of engine.projectRectUV(lens,meta,f,r)){
        extent=Math.max(extent,Math.abs(x*2-1),Math.abs(y*2-1));
      }
    };
    // The nearest projected edge can change when a lifted panel returns
    // to the bed. Include both ends of the player's Lift control.
    const poses=cfg.surfaceLift ? [base,{...base,elevatedZ:0},{...base,elevatedZ:.35}] : [base];
    for(const lens of poses){
      for(const {frame,anchors} of cfg.focusChecks??[]){
        for(const id of anchors){
          assert(Object.hasOwn(meta.anchors,id),'Missing focus check anchor '+id);
          measure(lens,frame,meta.anchors[id]);
        }
      }
      if(keep)for(let f=0;f<=143;f+=.25){
        const {cursor}=engine.evaluateTimeline(f,lens,meta);
        if(cursor.alpha>0)measure(lens,f,{...cursor.rect,plane:meta.heroSharpRects.control.plane});
      }
    }
    const limit=halfFov/Math.atan(Math.tan(halfFov/base.zoom)*extent/.95);
    // A tightly framed original can be closer to the edge than our
    // interactive margin. Preserve that safe endpoint so the first
    // keyboard step doesn't snap the camera back to the wider margin.
    const endpoint=i===20 && extent<=.99 ? base.zoom : 0;
    return Math.floor(Math.min(5,Math.max(limit,endpoint))*100+1e-7)/100;
  });
}

export function validateShot(cfg,meta,engine,dir) {
  layers(cfg,meta,dir);
  validateTextRect(cfg,meta);
  validateModalRects(cfg,meta);
  if(cfg.modal)validateModalActions(cfg,meta);
  const {stage,windowRect:w}=meta;
  let minCursorInsetPx=Infinity, minViewportInset=Infinity, cursorSamples=0;
  const frames=Array.from({length:573},(_,i)=>engine.evaluateTimeline(i/4,cfg,meta));
  if (cfg.emphasis?.mode==='text-sweep') {
    const [start,full,release,off]=cfg.emphasis.beats;
    if (cfg.activeFrames) assert(start>=cfg.activeFrames[0] && off<=cfg.activeFrames[1],
      'Text sweep must fit the active layout');
    let previous=0;
    for(const [i,ev] of frames.entries()){
      const f=i/4,{progress,alpha}=ev.textSweep;
      assert(progress>=0 && progress<=1 && alpha>=0 && alpha<=1,'Invalid text sweep');
      if(f<start || f>=off)assert(alpha===0 || progress===0,'Visible sweep outside its interval');
      if(f>=start && f<off){
        assert(progress>=previous,'Text sweep reversed');
        if(f>=full && f<=release)assert(progress===1 && alpha===1,'Missing reading hold');
        previous=progress;
      }
    }
  }
  for (const [i,ev] of frames.entries()) {
    if (cfg.surfaceLift)assert(ev.panelAlpha===1 && ev.liftedZ>=0,'Surface opacity or elevation');
    if (!(ev.cursor?.alpha>0))continue;
    assert(w,'Missing windowRect');
    const {uv:[u,v]}=ev.cursor;
    const clearance=(shot,cursor)=>{
      if(!(cursor?.alpha>0))return;
      const {rect,bounds,uv}=cursor;
      for(const b of [bounds,rect]){
        assert(b && b.w>0 && b.h>0,'Missing pointer footprint');
        const gaps={
          left:(Math.min(uv[0],b.x)-w.x)*stage.width,
          top:(Math.min(uv[1],b.y)-w.y)*stage.height,
          right:(w.x+w.w-Math.max(uv[0],b.x+b.w))*stage.width,
          bottom:(w.y+w.h-Math.max(uv[1],b.y+b.h))*stage.height,
        };
        const [edge,gap]=Object.entries(gaps).reduce((a,c)=>c[1]<a[1]?c:a);
        assert(gap>=8,`Cursor escapes 8 pt window clearance on ${edge} edge at frame ${i/4} (${gap.toFixed(2)} pt < 8.00 pt; adjust pointer.from/to or run "macroframe fit")`);
        minCursorInsetPx=Math.min(minCursorInsetPx,gap);
      }
      const corners=engine.projectRectUV(shot,meta,i/4,{...rect,plane:meta.heroSharpRects.control.plane});
      const vGaps={
        left:Math.min(...corners.map(([x])=>x*1440)),
        top:Math.min(...corners.map(([,y])=>y*810)),
        right:Math.min(...corners.map(([x])=>(1-x)*1440)),
        bottom:Math.min(...corners.map(([,y])=>(1-y)*810)),
      };
      const [vEdge,inset]=Object.entries(vGaps).reduce((a,c)=>c[1]<a[1]?c:a);
      assert(inset>=8,`Cursor escapes 8 px projected clearance on ${vEdge} edge at frame ${i/4} (${inset.toFixed(2)} px < 8.00 px; adjust pointer.from/to or run "macroframe fit")`);
      minViewportInset=Math.min(minViewportInset,inset);
    };
    clearance(cfg,ev.cursor);
    if(cfg.lesson?.angle){
      const lesson=engine.resolveLens(cfg,i/4,{lesson:true});
      clearance(lesson,engine.evaluateTimeline(i/4,lesson,meta).cursor);
    }
    if (ev.press>.95 && meta.heroSharpRects?.control) {
      const r=meta.heroSharpRects.control;
      assert(u>r.x && u<r.x+r.w && v>r.y && v<r.y+r.h,'Press misses control at frame '+i/4);
    }
    if (cfg.pointer?.trigger && ev.modal.press>.95) {
      const r=meta.triggerRect;
      assert(u>r.x && u<r.x+r.w && v>r.y && v<r.y+r.h,'Press misses modal trigger at frame '+i/4);
    }
    cursorSamples++;
  }
  assert(!cfg.pointer || cursorSamples>0,'Missing cursor samples');
  const z=frames.map(ev=>ev.liftedZ);
  if(cfg.surfaceLift)assert(z[0]===0 && z.at(-1)===0 && cfg.elevatedZ>0 && Math.abs(z[384]-cfg.elevatedZ)<0.0002 && Math.max(...z)<=cfg.elevatedZ*1.05,'Invalid lift');
  const path=frames.map(({driftXY,dollyZ})=>[...driftXY,dollyZ]);
  const peak=path.reduce((a,b)=>Math.hypot(...a)>Math.hypot(...b)?a:b);
  const length=Math.hypot(...peak);
  assert(length>0.0001 && Math.hypot(...path[0],...path.at(-1))<1e-7,'Stationary or open track');
  const t=path.map(p=>p.reduce((sum,x,i)=>sum+x*peak[i],0)/length**2);
  const error=Math.max(...path.map((p,i)=>Math.hypot(...p.map((x,k)=>x-t[i]*peak[k]))));
  const signs=t.slice(1).map((x,i)=>x-t[i]).filter(d=>Math.abs(d)>1e-9).map(Math.sign);
  const turns=signs.slice(1).filter((s,i)=>s!==signs[i]).length;
  assert(error<1e-7 && turns===1 && signs[0]===1,'Curved or orbiting camera track');
  const paint=cfg.emphasis?.mode==='text-sweep' && textPaint(dir,meta);
  const matte=paint && (meta.source?.standard==='native-crops' ? {kind:'native-ink-estimate'} : measureMatte(dir,meta,paint));
  return {framing:framing(cfg,meta,engine),samples:frames.length,signature:createHash('sha256').update(JSON.stringify(path)).digest('hex'),
    ...(paint && {textPaint:paint,matte}),
    maxPerpendicularDrift:error,turns,cursorSamples,minCursorInsetPx:cursorSamples?minCursorInsetPx:null,
    ...(Number.isFinite(minViewportInset) && {minViewportInsetPx:minViewportInset,viewportPx:[1440,810]}),peakZ:Math.max(...z),
    zoomLimits:zoomLimits(cfg,meta,engine)};
}

// Compare the entire pair before cropping. A moving caret, shifted capture,
// or another changing layer outside the label invalidates registration.
export function textSource(dir,meta){
  const r=meta.textRect;
  const panel=r.plane==='elevated'?meta.panelRect:{x:0,y:0,w:1,h:1};
  const file=png(dir,r.plane==='elevated'?'foreground.png':'parent.png');
  const rect=pixelRect({x:(r.x-panel.x)/panel.w,y:(r.y-panel.y)/panel.h,w:r.w/panel.w,h:r.h/panel.h},{...file,dpr:1});
  const {region,channels}=readPngRegion(file,rect);
  return {file,rect,region,channels,panel};
}

export function measureMatte(dir,meta,{paper,ink}){
  const {file,rect,panel}=textSource(dir,meta);
  const hidden=png(dir,'no-ink.png');
  assert(meta.stage.dpr===3 && file.width===hidden.width && file.height===hidden.height,
    'Expected registered 3x text plates');
  const all={x:0,y:0,w:file.width,h:file.height};
  const a=readPngRegion(file,all), b=readPngRegion(hidden,all);
  const mask=Buffer.alloc(rect.w*rect.h);
  const contrast=Math.hypot(...ink.map((c,i)=>c-paper[i]));
  let count=0,first=rect.w,last=0;
  for(let y=0;y<file.height;y++)for(let x=0;x<file.width;x++){
    const p=(y*file.width+x)*a.channels,q=(y*file.width+x)*b.channels;
    const dr=a.region[p]-b.region[q],dg=a.region[p+1]-b.region[q+1],db=a.region[p+2]-b.region[q+2];
    const da=(a.channels===4?a.region[p+3]:255)-(b.channels===4?b.region[q+3]:255);
    if(!(dr||dg||db||da))continue;
    const u=x-rect.x,v=y-rect.y;
    assert(u>=0 && v>=0 && u<rect.w && v<rect.h && !da,'Unregistered text plates');
    assert(paper.every((c,i)=>Math.abs(b.region[q+i]-c)<=2),'Text requires uniform underlying paper');
    mask[v*rect.w+u]=Math.min(255,Math.max(1,Math.round(255*Math.hypot(dr,dg,db)/contrast)));
    first=Math.min(first,u);last=Math.max(last,u);count++;
  }
  assert(count && first<rect.w*.2 && last>rect.w*.8 && count<mask.length*.85,
    'Missing or incomplete whole-phrase difference matte');
  return {kind:'dom-difference-3x',count,width:rect.w,height:rect.h,
    rect:{x:panel.x+rect.x/file.width*panel.w,y:panel.y+rect.y/file.height*panel.h,
      w:rect.w/file.width*panel.w,h:rect.h/file.height*panel.h},data:mask.toString('base64')};
}
