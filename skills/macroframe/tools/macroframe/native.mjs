import {fileURLToPath} from 'node:url';
import {join,dirname,sep,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {accessSync,chmodSync,constants,realpathSync,mkdirSync,readFileSync,renameSync,unlinkSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pngDimensions} from './validate.mjs';

const captureDeadlineMs=30_000;

export function regions(spec,live=false,burst=false) {
  const {width,height,areas,samples=1,intervalMs=0,receipt=false}=spec;
  if(!Number.isInteger(samples)||samples<1||samples>(burst?60:1))
    throw Error('Use 1–60 samples only in window review mode');
  if(!Number.isInteger(intervalMs)||intervalMs<0||intervalMs>=captureDeadlineMs)
    throw Error('Use a whole-number intervalMs from 0 to 29999');
  if(intervalMs && (!burst || samples<2))
    throw Error('Use a nonzero intervalMs only for window review bursts');
  if((samples-1)*intervalMs>=captureDeadlineMs)
    throw Error('The requested samples must fit within the 30-second capture deadline');
  if(typeof receipt!=='boolean'||(receipt && !burst))
    throw Error('Use receipt: true only in window review mode');
  const pixel=n=>Number.isSafeInteger(n) && n>=0 && n<=32768;
  if(!pixel(width)||!pixel(height)||!Array.isArray(areas)||!areas.length)throw Error('Specify window pixel dimensions and crop areas');
  const seen=new Set();
  for(const {name,rect,sha256} of areas){
    if(typeof name!=='string'||!/^[a-z0-9_-]+$/.test(name)||seen.has(name))throw Error('Use unique crop identifiers');
    seen.add(name);
    if((live||sha256!==undefined)&&!(typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)))
      throw Error('Pin each reviewed crop by SHA-256 before window capture');
    if(!Array.isArray(rect)||rect.length!==4||!rect.every(pixel))throw Error('Expected [x,y,width,height] in pixels');
    const [x,y,w,h]=rect;
    if(!w||!h||x+w>width||y+h>height||w*h===width*height)throw Error('Use a strict crop inside the window');
  }
  if(samples>1 && (areas.length!==1 || areas[0].sha256!=null))
    throw Error('Use a single unpinned area for burst review');
  return JSON.stringify({width,height,areas,samples,intervalMs,receipt});
}

export function checkReviewPath(parent){
  if(!resolve(parent).split(sep).includes('.smoke-tmp'))
    throw Error('New review crops must stay in private .smoke-tmp scratch');
}

export function createOutput(out,review){
  const parent=dirname(resolve(out));
  if(review)checkReviewPath(parent);
  mkdirSync(parent,{recursive:true,mode:0o700});
  if(review)checkReviewPath(realpathSync(parent));
  mkdirSync(out,{mode:0o700});
}

export function compileNativeHelper() {
  if(process.platform!=='darwin')throw Error('Native capture needs macOS');
  const source=fileURLToPath(new URL('./native.m',import.meta.url));
  const digest=createHash('sha256').update(readFileSync(source)).digest('hex');
  const cacheDir=join(tmpdir(),'macroframe-native-cache');
  mkdirSync(cacheDir,{recursive:true,mode:0o700});
  const bin=join(cacheDir,'capture-window-'+digest.slice(0,16));
  try {
    accessSync(bin,constants.X_OK);
    return {bin,cached:true};
  } catch {
    // Cache miss or non-executable binary; compile below.
  }
  const tmp=`${bin}.${process.pid}.${Date.now()}`;
  try {
    execFileSync('/usr/bin/clang',['-fobjc-arc','-mmacosx-version-min=14.0','-framework','AppKit',
      '-framework','ScreenCaptureKit','-framework','CoreGraphics','-framework','ImageIO',
      source,'-o',tmp],{stdio:'inherit'});
    chmodSync(tmp,0o700);
    renameSync(tmp,bin);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  return {bin,cached:false};
}

export function native(mode,input,out,file,review=false) {
  if(process.platform!=='darwin')throw Error('Native capture needs macOS');
  const config=regions(JSON.parse(readFileSync(file,'utf8')),mode==='window'&&!review,mode==='window'&&review);
  createOutput(out,review);
  const {bin}=compileNativeHelper();
  execFileSync(bin,[mode,input,out,config],{
    stdio:'inherit',
    timeout:mode==='window' ? captureDeadlineMs : undefined,
  });
}

export function inspectNative(mode,input) {
  if(mode==='file'){
    const bytes=readFileSync(input);
    const dims=pngDimensions(bytes);
    if(!dims)throw Error('Invalid PNG file: '+input);
    const result={mode:'file',input,pixelDimensions:[dims.width,dims.height]};
    console.log(JSON.stringify(result,null,2));
    return result;
  }
  if(mode==='window'){
    if(process.platform!=='darwin')throw Error('Native capture needs macOS');
    const {bin}=compileNativeHelper();
    const raw=execFileSync(bin,['inspect',input],{encoding:'utf8',timeout:15_000});
    const parsed=JSON.parse(raw);
    const result={mode:'window',...parsed};
    console.log(JSON.stringify(result,null,2));
    return result;
  }
  throw Error('Unknown inspect mode: '+mode);
}
