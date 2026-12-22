import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {planMovie,sourceFrame,lensAt} from './movie-edit.mjs';
import {compositeSplitRGBA,hash,webmEncoder,webpEncoder,writePoster} from './movie-encode.mjs';
import {movie} from './movie.mjs';
import {build,load} from './project.mjs';

const project={shots:[{id:'chart',lesson:{}}],themes:['light','dark']};
const cut={scene:'chart',theme:'dark'};
const plan=(cuts,args)=>planMovie({cuts},project,args);

test('60 Hz samples, final pose and a cut at an exact frame',()=>{
  const p=plan([cut,{...cut,start:24,end:72,speed:2}]);
  assert.equal(p.total,420);
  assert.equal(sourceFrame(p.cuts[0],1),.4);
  assert.equal(sourceFrame(p.cuts[0],359),143);
  assert.equal(sourceFrame(p.cuts[1],360),24);
  assert.equal(sourceFrame(p.cuts[1],390),48);
});

test('ramp integrates speed, sparse frames retain full edit timing',()=>{
  const p=plan([{...cut,start:10,end:110,duration:1,ramp:[0,2],lesson:true},
    {...cut,start:110,end:110,duration:.25}],{range:'20:70',stills:'67,30,30','stills-only':true});
  assert.deepEqual(p.stills,[30,67]);
  assert.equal(p.total,75);
  assert.equal(sourceFrame(p.cuts[0],30),35);
  assert.equal(sourceFrame(p.cuts[1],67),110);
});

test('reject invalid edits before opening a player',()=>{
  for(const bad of [{scene:'typo'},{theme:'unknown'},{lesson:'false'},{end:145},{start:-1},{duration:0},
    {duration:1,speed:1},{ramp:[0,0]},{speed:-1},{ramp:[2,-1]},{speed:null},{seconds:1}]){
    assert.throws(()=>plan([{...cut,...bad}]));
  }
  for(const args of [{range:'2:2'},{range:'1:361'},{width:'960.5'},{stills:'0,-1'},{range:'5:10',parity:'4'},
    {'stills-only':true},{'stills-only':true,stills:'20',audio:'mix.wav'},{renderer:'auto'}]){
    assert.throws(()=>plan([cut],args));
  }
});

test('lens knots follow the output clock and the last key holds',()=>{
  const lens=[{at:0,zoom:1.25,centerX:.25,centerY:.5},{at:10,zoom:2.75,centerX:.5,centerY:.5}];
  const p=plan([{...cut,duration:.5},{...cut,pass:'faceOn',lens},{...cut,pass:'focusMap'}],{raw:true});
  assert.equal(lensAt(p.cuts[0],1),null);
  assert.deepEqual(lensAt(p.cuts[1],35),{zoom:2,centerX:.375,centerY:.5});
  assert.equal(lensAt(p.cuts[1],31).zoom<1.27,true);
  assert.equal(lensAt(p.cuts[1],90).zoom,2.75);
  assert.equal(p.cuts[1].pass,'faceOn');
  assert.equal(p.cuts[2].pass,'focusMap');
  for(const config of [{pass:'plain'},{pass:'focusMap',lesson:true},{lens:[]},
    {lens:[{at:1,zoom:2}]},{lens:[{at:0,tiltRxDeg:-90}]},{lens:[{at:0,focusX:.5}]},
    {lens:[{at:0,zoom:1},{at:7,keyLight:1}]},{lens:[{at:0,zoom:1},{at:360,zoom:2}]},
    {lens:[{at:0,zoom:1},{at:0,zoom:2}]},{lens:[{at:0,unknown:0}]}])
    assert.throws(()=>plan([{...cut,...config}]));
  assert.throws(()=>plan([cut],{raw:true,audio:'mix.wav'}));
  assert.throws(()=>plan([cut],{raw:true,'stills-only':true,stills:'0'}));
});

test('preset defaults, overrides, and output format constraints',()=>{
  const master=plan([cut]);
  assert.equal(master.preset,'master');
  assert.equal(master.width,3840);
  assert.equal(master.crf,15);
  assert.equal(master.encoderPreset,'veryfast');
  assert.equal(master.webp,false);
  assert.equal(master.webm,false);
  assert.equal(master.poster,false);

  const web=plan([cut],{preset:'web'});
  assert.equal(web.preset,'web');
  assert.equal(web.width,1920);
  assert.equal(web.height,1080);
  assert.equal(web.crf,21);
  assert.equal(web.encoderPreset,'slow');

  const custom=plan([cut],{preset:'web',width:'640',crf:'24','encoder-preset':'medium',webp:true,webm:true,poster:true});
  assert.equal(custom.width,640);
  assert.equal(custom.crf,24);
  assert.equal(custom.encoderPreset,'medium');
  assert.equal(custom.webp,true);
  assert.equal(custom.webm,true);
  assert.equal(custom.poster,true);

  for(const bad of [{preset:'cinema'},{crf:-1},{crf:52},{crf:'abc'},{crf:''},{'encoder-preset':'turbo'},
    {'stills-only':true,stills:'0',webp:true},{'stills-only':true,stills:'0',webm:true},
    {raw:true,webp:true},{raw:true,webm:true}]){
    assert.throws(()=>plan([cut],bad));
  }
});

test('split pass validation and shot-level durationSec scaling',()=>{
  const p=plan([{...cut,pass:'split'},{...cut,pass:'split',splitAt:0.35,dividerPx:2}]);
  assert.equal(p.cuts[0].splitAt,0.5);
  assert.equal(p.cuts[0].dividerPx,0);
  assert.equal(p.cuts[1].splitAt,0.35);
  assert.equal(p.cuts[1].dividerPx,2);

  for(const bad of [{pass:'split',lesson:true},{pass:'split',splitAt:0.09},{pass:'split',splitAt:0.91},
    {pass:'split',dividerPx:-1},{pass:'split',dividerPx:9},{pass:'split',dividerPx:1.5},
    {pass:'beauty',splitAt:0.5},{pass:'faceOn',dividerPx:2}]){
    assert.throws(()=>plan([{...cut,...bad}]));
  }

  const shortProj={shots:[{id:'chart',durationSec:4,lesson:{}}],themes:['light','dark']};
  const scaled=planMovie({cuts:[cut]},shortProj,{});
  assert.equal(scaled.total,240);
  assert.equal(sourceFrame(scaled.cuts[0],120),72);
});

test('compositeSplitRGBA splices exact rows and blends neutral divider',()=>{
  const width=8,height=4,size=width*height*4;
  const left=Buffer.alloc(size),right=Buffer.alloc(size);
  for(let i=0;i<size;i+=4){
    left[i]=10;left[i+1]=20;left[i+2]=30;left[i+3]=255;
    right[i]=200;right[i+1]=100;right[i+2]=50;right[i+3]=255;
  }
  const plain=compositeSplitRGBA(left,right,width,height,0.5,0);
  assert.equal(plain.length,size);
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const o=(y*width+x)*4;
      assert.deepEqual([...plain.subarray(o,o+4)],x<4?[10,20,30,255]:[200,100,50,255]);
    }
  }
  const lined=compositeSplitRGBA(left,right,width,height,0.5,2);
  // splitX=4, halfLo=3, halfHi=5 -> x=3 blends left, x=4 blends right
  const l3=(3)*4,r4=(4)*4;
  assert.deepEqual([...lined.subarray(l3,l3+4)],
    [Math.round(10*0.35+230*0.65),Math.round(20*0.35+230*0.65),Math.round(30*0.35+230*0.65),255]);
  assert.deepEqual([...lined.subarray(r4,r4+4)],
    [Math.round(200*0.35+230*0.65),Math.round(100*0.35+230*0.65),Math.round(50*0.35+230*0.65),255]);
  assert.deepEqual([...lined.subarray(2*4,2*4+4)],[10,20,30,255]);
  assert.deepEqual([...lined.subarray(5*4,5*4+4)],[200,100,50,255]);
});

test('writePoster, webpEncoder, and webmEncoder encode synthetic frames and clean staging',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'macroframe-enc-'));
  try{
    const width=64,height=36,size=width*height*4;
    const synthPlan={width,height,from:0,to:4};
    const mkFrame=shift=>{
      const buf=Buffer.alloc(size);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const o=(y*width+x)*4;
        buf[o]=(x*4+shift)&255;buf[o+1]=(y*7+shift)&255;buf[o+2]=128;buf[o+3]=255;
      }
      return buf;
    };
    const poster=writePoster(mkFrame(0),synthPlan,dir);
    assert.equal(poster.png.file,'poster.png');
    assert(poster.png.bytes>0 && poster.png.sha256.length===64);
    assert(existsSync(join(dir,'poster.png')));
    if(poster.webp){
      assert.equal(poster.webp.file,'poster.webp');
      assert(poster.webp.bytes>0 && poster.webp.sha256.length===64);
      assert(existsSync(join(dir,'poster.webp')));
    }

    const webp=webpEncoder(synthPlan,dir);
    const webm=webmEncoder(synthPlan,join(dir,'movie.webm'));
    for(let i=0;i<4;i++){
      const f=mkFrame(i*32);
      await webp.write(f);
      await webm.write(f);
    }
    const webpMeta=await webp.finish();
    const webmMeta=await webm.finish();
    assert.equal(webpMeta.file,'movie.webp');
    assert.equal(webpMeta.frames,2);
    assert.equal(webpMeta.fps,20);
    assert(webpMeta.bytes>0 && existsSync(join(dir,'movie.webp')));
    assert.equal(webmMeta.file,'movie.webm');
    assert.equal(webmMeta.codec,'vp9');
    assert.equal(webmMeta.frames,4);
    assert(webmMeta.bytes>0 && existsSync(join(dir,'movie.webm')));
    assert.equal(readdirSync(dir).some(n=>n.startsWith('.webp-frames-')),false);
  }finally{
    rmSync(dir,{recursive:true,force:true});
  }
});

test('export and capture flags cannot silently cross command boundaries',()=>{
  const cli=fileURLToPath(new URL('./bin/macroframe.mjs',import.meta.url));
  for(const [command,flag] of [['capture','--raw'],['movie','--cpu-raster']]){
    assert.throws(()=>execFileSync(process.execPath,[cli,command,flag],{stdio:'pipe'}),
      error=>error.status!==0 && error.stderr.toString().includes(flag+' applies only'));
  }
});

function browserTools(){
  const require=createRequire(import.meta.url);
  const playwright=process.env.MACROFRAME_PLAYWRIGHT;
  const {chromium}=require(playwright?resolve(playwright):'playwright');
  const cache=join(homedir(),'Library/Caches/ms-playwright');
  const executablePath=process.env.MACROFRAME_SHELL ||
    (existsSync(cache) && readdirSync(cache).filter(d=>d.startsWith('chromium_headless_shell-')).sort().reverse()
      .map(d=>join(cache,d,'chrome-headless-shell-mac-arm64/chrome-headless-shell')).find(existsSync));
  return {chromium,executablePath};
}

const scratch=process.env.MACROFRAME_MOVIE_TEST;
test('offline two-theme edit, sample-trimmed WAV, player parity, presets and split pass',{skip:!scratch},async()=>{
  const dir=mkdtempSync(join(scratch,'movie-'));
  const cli=fileURLToPath(new URL('./bin/macroframe.mjs',import.meta.url));
  const run=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd:dir});
  const ffmpeg=(...args)=>execFileSync('ffmpeg',['-nostdin','-v','error',...args],{cwd:dir,maxBuffer:4e6});
  const json=(name,data)=>writeFileSync(join(dir,name),JSON.stringify(data));
  json('macroframe.spec.json',{...project,version:'r1',title:'Chart',lightTheme:'light',
    shots:[{id:'chart',title:'Chart',persistentPlate:true,move:{name:'push',travel:[0,.02,.4],beats:[0,80,100,143]}}]});
  for(const theme of project.themes){
    const base='.smoke-tmp/r1/site/layers/chart/'+theme;
    mkdirSync(join(dir,base),{recursive:true});
    json(base+'/meta.json',{theme,shotId:'chart',stage:{width:480,height:320,dpr:1},
      windowRect:{x:0,y:0,w:1,h:1},depthMask:false});
    ffmpeg('-f','lavfi','-i',(theme==='light'?'smptebars':'testsrc2')+'=size=480x320','-frames:v','1',base+'/parent.png');
  }
  run('build');
  ffmpeg('-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=0.4','-ac','2','mix.wav');
  json('edit.json',{cuts:[{...cut,start:12,end:24,duration:.2},{...cut,theme:'light',duration:.2,ramp:[1,2]}]});
  run('movie','--renderer','swiftshader','--edit','edit.json','--out','proof','--width','640','--audio','mix.wav',
    '--range','9:15','--parity','10,13','--stills','10,13');
  const report=JSON.parse(readFileSync(join(dir,'proof/movie.json')));
  assert.equal(report.video.frames,6);
  assert.equal(report.video.audio.fromSample,7200);
  assert.equal(report.video.audio.toSample,12000);
  for(const sample of Object.values(report.samples)){
    const raw=ffmpeg('-i','proof/'+sample.file,'-vf','vflip','-pix_fmt','rgba','-f','rawvideo','pipe:1');
    assert.equal(hash(raw),sample.rgbaBottomUpSha256);
    assert.equal(sample.playerSha256,sample.rgbaBottomUpSha256);
    assert(sample.videoRgbMae<5 && sample.videoRgbPsnrDb>25);
  }
  assert.notEqual(report.samples[10].playerSha256,report.samples[13].playerSha256);
  const lens=[{at:0,tiltRxDeg:-28,tableSpinDeg:-23,camRollDeg:8,zoom:1.4},
    {at:2,tiltRxDeg:-48,tableSpinDeg:-27,camRollDeg:12,zoom:2.4}];
  json('passes.json',{cuts:['faceOn','beauty','focusMap'].map(pass=>({...cut,pass,lens,duration:.05}))});
  run('movie','--renderer','swiftshader','--edit','passes.json','--out','passes','--width','320',
    '--raw','--range','1:8','--parity','1,4,7');
  const p=JSON.parse(readFileSync(join(dir,'passes/movie.json')));
  assert.deepEqual(readdirSync(join(dir,'passes')).sort(),['frames.rgba','movie.json']);
  const raw=readFileSync(join(dir,'passes/frames.rgba')),size=320*180*4;
  if(process.platform!=='win32')assert.equal(statSync(join(dir,'passes/frames.rgba')).mode&0o077,0);
  assert.equal(raw.length,7*size);
  for(const i of [1,4,7])assert.equal(hash(raw.subarray((i-1)*size,i*size)),p.samples[i].playerSha256);
  assert.equal(p.samples[1].state.tiltRxDeg,0);
  assert.equal(p.samples[4].state.tiltRxDeg,-38);
  assert.equal(p.samples[4].state.zoom,1.9);
  assert.equal(p.samples[7].state.inspector,true);
  assert.equal(new Set([1,4,7].map(i=>p.samples[i].playerSha256)).size,3);

  // Direct movie() checks for preset web vs master, webp/poster, and split pass byte parity.
  const spec=load(join(dir,'macroframe.spec.json'));
  const siteRoot=join(dir,'.smoke-tmp/r1/site');
  const proj=await build(siteRoot,spec,false,dir);
  const tools=browserTools();
  json('web-edit.json',{cuts:[{...cut,duration:.1}]});
  const masterRep=await movie({project:proj,root:siteRoot,args:{edit:join(dir,'web-edit.json'),out:join(dir,'out-master'),
    renderer:'swiftshader',preset:'master',width:'320'},...tools});
  const webRep=await movie({project:proj,root:siteRoot,args:{edit:join(dir,'web-edit.json'),out:join(dir,'out-web'),
    renderer:'swiftshader',preset:'web',width:'320',webp:true,poster:true},...tools});
  assert(webRep.video.bytes<masterRep.video.bytes,'Expected web preset MP4 smaller than master');
  assert.equal(webRep.video.matrix,'bt709');
  assert.equal(webRep.video.transfer,'iec61966-2-1');
  assert.equal(webRep.video.primaries,'bt709');
  assert.equal(webRep.video.range,'tv');
  assert(webRep.webp.bytes>0 && existsSync(join(dir,'out-web/movie.webp')));
  assert(webRep.poster.png.bytes>0 && existsSync(join(dir,'out-web/poster.png')));
  if(webRep.poster.webp)assert(webRep.poster.webp.bytes>0 && existsSync(join(dir,'out-web/poster.webp')));

  json('split-edit.json',{cuts:[
    {...cut,pass:'faceOn',lens,duration:.05},
    {...cut,pass:'beauty',lens,duration:.05},
    {...cut,pass:'split',splitAt:0.5,dividerPx:0,lens,duration:.05}
  ]});
  const splitRep=await movie({project:proj,root:siteRoot,args:{edit:join(dir,'split-edit.json'),out:join(dir,'out-split'),
    renderer:'swiftshader',width:'320',raw:true,parity:'1,4,7'},...tools});
  const splitRaw=readFileSync(join(dir,'out-split/frames.rgba'));
  const faceFrame=splitRaw.subarray(1*size,2*size);
  const beautyFrame=splitRaw.subarray(4*size,5*size);
  const splitFrame=splitRaw.subarray(7*size,8*size);
  const expectedSplit=compositeSplitRGBA(faceFrame,beautyFrame,320,180,0.5,0);
  assert.equal(hash(splitFrame),hash(expectedSplit));
  assert.equal(splitRep.samples[7].playerSha256,hash(expectedSplit));
});
