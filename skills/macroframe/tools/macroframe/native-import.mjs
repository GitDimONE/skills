// Replay reviewed, window-relative PNGs. The recipe pin covers both the
// measurements and the per-file checksums. Build repeats this derivation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {dirname, join, sep} from 'node:path';
import {readFileSync, realpathSync} from 'node:fs';
import {crc32, deflateSync} from 'node:zlib';
import {pngDimensions, readPngRegion} from './validate.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const key = /^[a-zA-Z0-9][\w-]*$/;
const vector = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isSafeInteger);
const point = (p, w, h) => vector(p, 2) && p[0] >= 0 && p[0] < w && p[1] >= 0 && p[1] < h;
const bounds = (r, w, h) => vector(r, 4) && point(r.slice(0, 2), w, h) &&
  r[2] > 0 && r[3] > 0 && r[0] + r[2] <= w && r[1] + r[3] <= h;

function checkPng(bytes) {
  assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
    bytes.toString('ascii',12,16)==='IHDR' && bytes[24]===8 && [2,6].includes(bytes[25]) &&
    bytes[26]===0 && bytes[27]===0 && bytes[28]===0,'Expected noninterlaced 8-bit RGB or RGBA');
  let pixels=false;
  for(let p=8;p+12<=bytes.length;){
    const end=p+8+bytes.readUInt32BE(p);
    assert(end+4<=bytes.length && bytes.readUInt32BE(end)===crc32(bytes.subarray(p+4,end)),
      'Invalid PNG chunk or checksum');
    const name=bytes.toString('ascii',p+4,p+8);
    if(name==='IDAT')pixels=true;
    if(name==='IEND' && pixels && end+4===bytes.length)return;
    p=end+4;
  }
  assert.fail('Missing PNG pixels or end marker');
}

function pinned(root, file, hash) {
  assert(typeof file === 'string' && file.split('/').every(p => /^[\w-][\w.-]*$/.test(p)), 'Use a relative native file');
  const path = realpathSync(join(root, file));
  assert(path.startsWith(realpathSync(root) + sep), 'Native file outside its directory');
  const bytes = readFileSync(path);
  assert(digest(bytes) === hash, 'SHA-256 mismatch for ' + file);
  return {path, bytes};
}

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// Opaque faces preserve each measured sRGB sample. Never rescale a layer.
function png({region, channels}, w, h) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  const stride = w * channels;
  const scanlines = Buffer.alloc((stride + 1) * h);
  for (let j = 0; j < h; j++) {
    region.copy(scanlines, j * (stride + 1) + 1, j * stride, (j + 1) * stride);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('sRGB', Buffer.from([0])), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
}

function crop(image, [x,y,w,h]) {
  return png(readPngRegion(image, {x,y,w,h}), w, h);
}

function emptyBed(image, {rect, sample, feather = 0, isolate = false}) {
  const {width: w, height: h} = image;
  assert(point(sample, w, h) && Number.isSafeInteger(feather) && feather >= 0, 'Invalid bed sample or falloff');
  const raster = readPngRegion(image, {x:0, y:0, w, h});
  const {region, channels} = raster;
  const start = (w * sample[1] + sample[0]) * channels;
  const paper = Buffer.from(region.subarray(start, start + channels));
  const [x,y,width,height] = rect;
  assert(sample[0] < x || sample[1] < y || sample[0] >= x + width || sample[1] >= y + height,
    'Sample paper outside the lifted face');
  if (isolate) {
    region.fill(paper);
    return png(raster,w,h);
  }
  for (let j = Math.max(0,y-feather); j < Math.min(h,y+height+feather); j++) {
    for (let i = Math.max(0,x-feather); i < Math.min(w,x+width+feather); i++) {
      const d = Math.hypot(Math.max(x-i,0,i-x-width+1), Math.max(y-j,0,j-y-height+1));
      const t = feather ? Math.min(1,d/feather) : 0;
      const original = t*t*(3-2*t);
      const offset = (w*j+i)*channels;
      for (let c = 0; c < channels; c++) {
        region[offset+c] = Math.round(paper[c] + original * (region[offset+c] - paper[c]));
      }
    }
  }
  return png(raster, w, h);
}

export function nativeLayers(root, source, shotId, theme) {
  const recipe = pinned(root, source.path, source.sha256);
  const r = JSON.parse(recipe.bytes);
  const {dpr, appearance, windowPixelDimensions: size, frames} = r;
  assert(r.schemaVersion === 1 && /^[\w-]+(?:\.[\w-]+)+$/.test(r.bundleIdentifier),
    'Expected a versioned native recipe with an app bundle identifier');
  assert(['light','dark'].includes(appearance) && [1,2,3,4].includes(dpr), 'Invalid native appearance or dpr');
  assert(vector(size,2) && size.every(v => v > 0), 'Missing window dimensions');
  assert(frames && typeof frames==='object' && !Array.isArray(frames) && Object.hasOwn(frames, r.parent),
    'Missing parent exposure');
  const base = frames[r.parent].rect;
  assert(bounds(base,...size), 'Invalid native window crop');
  const [, , width, height] = base;
  assert(2*width === 3*height && width % dpr === 0 && height % dpr === 0 &&
    width * height <= 33554432, 'Expected a 3:2 stage at an integer logical size');
  const images = new Map();
  for (const [id, frame] of Object.entries(frames)) {
    assert(key.test(id) && typeof frame.path==='string' && frame.path.endsWith('.png') &&
      bounds(frame.rect,...size), 'Invalid native frame');
    assert.deepEqual(frame.rect,base,'Changed window crop in '+id);
    const file = pinned(dirname(recipe.path), frame.path, frame.sha256);
    assert.deepEqual(pngDimensions(file.bytes),{width,height},'Changed dimensions in '+id);
    checkPng(file.bytes);
    images.set(id, {...file, width, height});
  }
  const image = id => {
    assert(images.has(id), 'Unknown native exposure ' + id);
    return images.get(id);
  };
  const box = (value, plane = 'parent') => {
    const rect = value.rect ?? value;
    assert(bounds(rect,width,height) && ['parent','elevated'].includes(value.plane??plane),
      'Invalid native measurement: ' + JSON.stringify(value));
    const [x,y,w,h] = rect;
    return {x:x/width, y:y/height, w:w/width, h:h/height, plane:value.plane ?? plane};
  };
  const map = (rects = {}) => Object.fromEntries(Object.entries(rects).map(([id,rect]) => {
    assert(key.test(id) && ['parent','elevated'].includes(rect.plane ?? 'parent'), 'Invalid native anchor');
    return [id,box(rect)];
  }));
  const meta = {
    shotId, theme, appearance, stage:{width:width/dpr, height:height/dpr, dpr, foregroundDpr:dpr, depthMaskDpr:1},
    source:{standard:'native-crops',sha256:source.sha256,bundleIdentifier:r.bundleIdentifier},
    windowRect:box([0,0,width,height]), depthMask:false,
    anchors:map(r.anchors), heroSharpRects:map(r.heroSharpRects),
  };
  const files = new Map();
  const parent = image(r.parent);
  files.set('parent.png',parent.bytes);
  if (r.paper) {
    assert(point(r.paper,width,height),'Measure the surround inside the capture');
    meta.paperUV = [(r.paper[0]+.5)/width, (r.paper[1]+.5)/height];
  }
  if (r.opening) {
    files.set('opening.png',image(r.opening).bytes);
    meta.opening = true;
  }
  if (r.lift) {
    const lift = r.lift;
    assert((lift.isolate===undefined || typeof lift.isolate==='boolean') &&
      !(lift.clean && (lift.isolate || lift.feather)) && !(lift.isolate && lift.feather),
      'Use one of clean, isolated or feathered paper');
    meta.panelRect = box(lift.rect,'elevated');
    meta.bedRect = box(lift.rect);
    assert(Number.isFinite(lift.radius) && lift.radius >= 0 &&
      lift.radius <= Math.min(...lift.rect.slice(2))/2, 'Invalid face radius');
    meta.panelRadiusPx = lift.radius / dpr;
    files.set('foreground.png',crop(parent,lift.rect));
    files.set('state-commit.png',r.commit ? crop(image(r.commit),lift.rect) : files.get('foreground.png'));
    files.set('parent.png',lift.clean ? image(lift.clean).bytes : emptyBed(parent,lift));
    if (!lift.clean && (lift.feather || lift.isolate)) {
      files.set('seated.png',emptyBed(parent,{...lift, feather:0, isolate:false}));
      meta.seated = true;
    }
  } else if (r.commit) {
    files.set('state-commit.png',image(r.commit).bytes);
    meta.flatCommit = true;
  }
  if (r.ink) {
    const inks = Array.isArray(r.ink) ? r.ink : [r.ink];
    assert(inks.length>0 && inks.length<=4, 'Expected one to four ink measurements');
    for(const {rect,paper,mark,plane='parent',radius=1.32} of inks) {
      assert(plane==='parent' || (plane==='elevated' && r.lift), 'Ink needs a measured plane');
      const raised=plane==='elevated';
      // Input coordinates always reference the full crop. The GPU samples
      // a separate texture once a face has been cut out of its parent.
      const [x,y,w,h]=raised?r.lift.rect:[0,0,width,height];
      const local=([u,v])=>[u-x,v-y];
      const uv=p=>local(p).map((v,i)=>(v+.5)/(i?h:w));
      assert(vector(rect,4) && bounds([...local(rect),rect[2],rect[3]],w,h),'Ink outside its plane');
      assert([paper,mark].every(p=>vector(p,2) && point(local(p),w,h)) &&
        (paper[0]!==mark[0] || paper[1]!==mark[1]), 'Expected two measured ink samples');
      assert(Number.isFinite(radius) && radius>=.5 && radius<=1.5, 'Invalid ink radius');
      const set=meta[raised?'faceInk':'ink']??=[];
      set.push({rect:{x:(rect[0]-x)/w,y:(rect[1]-y)/h,w:rect[2]/w,h:rect[3]/h,plane},
        samples:[...uv(paper),...uv(mark)],radius});
    }
  }
  if (r.press) {
    const pressed = image(r.press.frame);
    meta.controlPress = {rect:box(r.press.rect)};
    // A measured parent compresses in place. A second copy would paint
    // unprocessed strokes back over the reconstructed ink.
    if (!meta.ink || pressed !== parent) {
      meta.controlPress.file = 'control-press.png';
      files.set(meta.controlPress.file,crop(pressed,r.press.rect));
    }
  }
  if (r.modal) {
    meta.triggerRect = box(r.modal.trigger);
    meta.modalRect = box(r.modal.rect);
    assert(Number.isFinite(r.modal.radius) && r.modal.radius>=0 &&
      r.modal.radius<=Math.min(...r.modal.rect.slice(2))/2, 'Invalid menu radius');
    meta.modalRadiusPx = r.modal.radius / dpr;
  }
  if (r.textInk) {
    const {rect:[x,y,w,h], pad, plane} = r.textInk;
    assert(Number.isSafeInteger(pad) && pad>=0 && pad<=2*dpr, 'Invalid text padding');
    meta.textInkRect = box(r.textInk);
    meta.textRect = box([x-pad,y-pad,w+2*pad,h+2*pad],plane);
  }
  const actionIds=new Set();
  if (r.actions) meta.actions = r.actions.map(({id,frames: ids,timed,offsets,rect}) => {
    assert(typeof id==='string' && key.test(id) && !actionIds.has(id) && Array.isArray(ids) &&
      ids.length && ids.every(v=>typeof v==='string' && images.has(v)) &&
      (timed===undefined || typeof timed==='boolean'), 'Invalid or duplicate native action');
    actionIds.add(id);
    const action = {id, rect:rect ? box(rect) : meta.windowRect, files:[]};
    ids.forEach((frame,i) => {
      const name = 'actions/'+id+'-'+i+'.png';
      files.set(name,rect ? crop(image(frame),rect) : image(frame).bytes);
      action.files.push(name);
    });
    if (timed) {
      assert(ids.length>1 && ids.every((id,i)=>{
        const {sample,deliveryMs}=frames[id], prev=frames[ids[i-1]];
        return Number.isSafeInteger(sample) && sample>=0 && Number.isFinite(deliveryMs) && deliveryMs>=0 &&
          (!i || (sample>prev.sample && deliveryMs>prev.deliveryMs));
      }),'Expected ordered receipt samples and delivery times');
      const start = frames[ids[0]].deliveryMs;
      action.timesMs = ids.map(frame => frames[frame].deliveryMs - start);
    }
    if (offsets!==undefined) {
      const w=rect?.[2]??width, h=rect?.[3]??height;
      assert(Array.isArray(offsets) && offsets.length===ids.length && offsets.every(pair=>
        Array.isArray(pair) && pair.length===2 && pair.every(Number.isFinite) &&
        Math.abs(pair[0])<w && Math.abs(pair[1])<h),'Expected one overlapping registration per frame');
      action.offsets = offsets.map(([x,y]) => [x/w,y/h]);
    }
    return action;
  });
  files.set('meta.json',Buffer.from(JSON.stringify(meta,null,2)+'\n'));
  return files;
}
