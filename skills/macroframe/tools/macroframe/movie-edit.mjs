import assert from 'node:assert/strict';
import {CHOREOGRAPHY,validateMovieLens} from './engine.mjs';

export const fps=60;
const positive=n=>Number.isFinite(n) && n>0;
const encoderPresets=['ultrafast','superfast','veryfast','faster','fast','medium','slow','slower','veryslow'];
function keys(obj,allowed,label){
  assert(obj && typeof obj==='object' && !Array.isArray(obj),'Expected '+label+' object');
  for(const key of Object.keys(obj))assert(allowed.includes(key),'Unknown '+label+' field '+key);
}

export function planMovie(edit,project,args={}){
  keys(args,['spec','edit','out','audio','range','width','stills','parity','renderer','stills-only','raw',
    'preset','crf','encoder-preset','webp','webm','poster'],'movie option');
  keys(edit,['cuts'],'edit');
  assert(Array.isArray(edit.cuts) && edit.cuts.length,'Expected at least one cut');
  const preset=args.preset??'master';
  assert(['master','web'].includes(preset),'Expected --preset master or web');
  const width=args.width!=null?Number(args.width):(preset==='web'?1920:3840),height=width*9/16;
  assert(width>=320 && width<=3840 && width%32===0,'Expected --width divisible by 32 from 320 to 3840');
  assert(args.crf==null || String(args.crf).trim()!=='','Expected --crf from 0 to 51');
  const crf=args.crf!=null?Number(args.crf):(preset==='web'?21:15);
  assert(Number.isFinite(crf) && crf>=0 && crf<=51,'Expected --crf from 0 to 51');
  const encoderPreset=args['encoder-preset']??(preset==='web'?'slow':'veryfast');
  assert(encoderPresets.includes(encoderPreset),'Unknown --encoder-preset '+encoderPreset);
  const renderer=args.renderer??(process.platform==='darwin' && process.arch==='arm64'?'metal':'swiftshader');
  assert(['metal','swiftshader'].includes(renderer),'Expected --renderer metal or swiftshader');
  let total=0;
  const cuts=edit.cuts.map((cut,i)=>{
    const label='cut '+(i+1);
    keys(cut,['scene','theme','start','end','duration','speed','ramp','lesson','pass','lens','splitAt','dividerPx'],label);
    const {scene,theme,start=0,end=CHOREOGRAPHY.totalFrames,duration,speed=1,ramp=[1,1],lesson=false}=cut;
    const shotObj=project.shots.find(s=>s.id===scene);
    assert(shotObj && project.themes.includes(theme),'Unknown scene or theme in '+label);
    assert(typeof lesson==='boolean','Expected boolean lesson in '+label);
    const pass=cut.pass===undefined?'beauty':cut.pass;
    assert(['beauty','faceOn','focusMap','split'].includes(pass),'Unknown pass in '+label);
    assert(pass==='beauty'||!lesson,'Guides require the beauty pass in '+label);
    assert(pass==='split' || (cut.splitAt===undefined && cut.dividerPx===undefined),
      'splitAt and dividerPx require the split pass in '+label);
    const splitAt=cut.splitAt??0.5,dividerPx=cut.dividerPx??0;
    if(pass==='split'){
      assert(Number.isFinite(splitAt) && splitAt>=0.1 && splitAt<=0.9,'Expected splitAt from 0.1 to 0.9 in '+label);
      assert(Number.isInteger(dividerPx) && dividerPx>=0 && dividerPx<=8,'Expected integer dividerPx from 0 to 8 in '+label);
    }
    if(lesson)assert(shotObj.lesson,'No lesson configured for '+scene);
    assert(Number.isFinite(start) && start>=0 && start<CHOREOGRAPHY.totalFrames &&
      Number.isFinite(end) && end>=start && end<=CHOREOGRAPHY.totalFrames,'Invalid source frames in '+label);
    assert(Array.isArray(ramp) && ramp.length===2 && ramp.every(n=>Number.isFinite(n) && n>=0)
      && positive(ramp[0]+ramp[1]),'Expected two nonnegative ramp speeds with positive sum in '+label);
    assert(positive(speed) && (duration===undefined || (positive(duration) && cut.speed===undefined)),
      'Use a positive duration or speed in '+label);
    const shotSec=shotObj.durationSec??CHOREOGRAPHY.durationSec;
    assert(positive(shotSec),'Invalid shot durationSec for '+scene);
    const count=Math.round(fps*(duration??(end-start)/CHOREOGRAPHY.totalFrames*shotSec/speed));
    const first=total;
    total+=count;
    assert(count>0 && Number.isSafeInteger(total),'Invalid length in '+label);
    if(cut.lens!==undefined){
      assert(Array.isArray(cut.lens)&&cut.lens.length,'Expected lens keys in '+label);
      let fields,previous=-1;
      for(const key of cut.lens){
        assert(key&&typeof key==='object'&&!Array.isArray(key),'Invalid lens key in '+label);
        const {at,...values}=key;
        assert(Number.isInteger(at)&&at>previous&&at<count&&(previous!==-1||at===0),
          'Start at zero and order lens keys within '+label);
        validateMovieLens(values);
        const names=Object.keys(values).sort();
        fields??=names;
        assert.deepEqual(names,fields,'Keep the same lens fields in '+label);
        previous=at;
      }
    }
    return {scene,theme,lesson,start,end,ramp,first,count,pass,lens:cut.lens,
      ...(pass==='split'?{splitAt,dividerPx}:{})};
  });
  assert(args.range===undefined || /^\d+:\d+$/.test(args.range),'Expected --range START:END');
  const [from,to]=args.range?.split(':').map(Number)??[0,total];
  assert(from<to && to<=total,'Range outside the edit of '+total+' frames');
  function selection(value){
    if(value===undefined)return [];
    assert(/^\d+(,\d+)*$/.test(value),'Expected comma-separated film frames');
    const list=value.split(',').map(Number);
    assert(list.every(n=>n>=from && n<to),'Selected frame outside the output range');
    return [...new Set(list)].sort((a,b)=>a-b);
  }
  const stills=selection(args.stills),parity=selection(args.parity),stillsOnly=Boolean(args['stills-only']);
  assert(!stillsOnly || (!args.audio && (stills.length || parity.length)),
    'Use --stills-only with --stills or --parity and no audio');
  const raw=Boolean(args.raw);
  assert(!raw || (!args.audio && !stillsOnly),'Use --raw without --audio or --stills-only');
  const webp=Boolean(args.webp),webm=Boolean(args.webm),poster=Boolean(args.poster);
  assert((!webp && !webm) || (!stillsOnly && !raw),'Cannot use --webp or --webm with --stills-only or --raw');
  return {width,height,fps,renderer,preset,crf,encoderPreset,cuts,total,from,to,stills,parity,stillsOnly,raw,
    webp,webm,poster};
}

// Positions are local output frames, independent of the 24 Hz source clock.
// Use minimum-jerk easing between knots and hold the final exposure.
export function lensAt({first,lens},index){
  if(!lens)return null;
  const frame=index-first;
  let i=0;
  while(i+1<lens.length && lens[i+1].at<=frame)i++;
  const {at,...values}=lens[i],next=lens[i+1];
  if(!next||frame===at)return values;
  const t=(frame-at)/(next.at-at);
  const k=t*t*t*(10+t*(-15+6*t));
  for(const name of Object.keys(values))values[name]+=k*(next[name]-values[name]);
  return values;
}

// Integrate constant acceleration and normalize to the entire source span.
// setFrame holds the last pose from 143 until the shot boundary.
export function sourceFrame({first,count,start,end,ramp:[a,b]},index){
  const u=(index-first)/count;
  const position=u*((2-u)*(a/(a+b))+u*(b/(a+b)));
  return Math.min(CHOREOGRAPHY.totalFrames-1,start+(end-start)*position);
}
