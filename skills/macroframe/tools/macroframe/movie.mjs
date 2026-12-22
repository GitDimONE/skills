import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {closeSync,mkdirSync,openSync,readFileSync,renameSync,writeFileSync,writeSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname,extname,join,resolve} from 'node:path';
import {launchHeadlessShell} from './browser.mjs';
import {paths} from './project.mjs';
import {planMovie,sourceFrame,lensAt} from './movie-edit.mjs';
import {comparePlayer,encoder,hash,still,webmEncoder,webpEncoder,writePoster} from './movie-encode.mjs';

// A single reusable raw frame avoids large base64 strings and disk sequences.
// Accept only the current POST, on a private loopback path, and serve only the
// validated build's assets. The document cannot connect to external origins.
async function transport(root,project,plan){
  const prefix='/'+randomUUID()+'/',allowed=new Set(['index.html',...paths(project)]);
  const types={'.html':'text/html','.js':'text/javascript','.json':'application/json','.png':'image/png'};
  const frame=Buffer.alloc(plan.width*plan.height*4);
  let expected,origin,failure;
  const server=createServer(async(req,res)=>{
    if(req.headers.host!=='127.0.0.1:'+server.address().port || !req.url.startsWith(prefix)){
      res.writeHead(404).end();
      return;
    }
    try{
      const name=req.url.slice(prefix.length).split('?')[0];
      if(req.method==='POST' && expected && name===expected && req.headers.origin===origin){
        expected=null;
        assert.equal(Number(req.headers['content-length']),frame.length,'Wrong frame payload');
        let pos=0;
        for await(const chunk of req)pos+=chunk.copy(frame,pos);
        assert.equal(pos,frame.length);
        res.writeHead(204).end();
        return;
      }
      assert(req.method==='GET' && allowed.has(name),'Unexpected movie asset '+name);
      const bytes=readFileSync(join(root,name));
      if(Object.hasOwn(project.assets,name))assert.equal(hash(bytes),project.assets[name],'Changed asset '+name);
      if(name==='macroframe-contract.json')assert.equal(JSON.parse(bytes).digest,project.digest,'Changed build');
      res.writeHead(200,{'Content-Type':types[extname(name)],'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}).end(bytes);
    }catch(err){failure=err;res.writeHead(400).end()}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  return {
    url:origin+prefix,frame,
    expect(index){expected='frame-'+index;return expected},
    check(){if(failure)throw failure;assert(!expected,'Missing frame upload')},
    close(){server.close();server.closeAllConnections()}
  };
}

async function openPlayer(page,url,cut,plan){
  const query=new URLSearchParams({shot:cut.scene,theme:cut.theme});
  assert.equal((await page.goto(url+'index.html?'+query)).status(),200);
  await page.waitForFunction(()=>window.__MACROFRAME__!=null);
  return page.evaluate(async({width,height,lesson,pass})=>{
    const stage=window.__MACROFRAME__,canvas=document.querySelector('#gl-stage');
    stage.pause();
    await stage.ready;
    canvas.style.setProperty('width',width/2+'px','important');
    canvas.style.setProperty('height',height/2+'px','important');
    if(lesson)await stage.setLesson(true);
    if(pass==='faceOn')stage.setStraight(true);
    if(pass==='focusMap')stage.setInspector(true);
    const gl=canvas.getContext('webgl2');
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
  },{width:plan.width,height:plan.height,lesson:cut.lesson,pass:cut.pass});
}

async function seek(page,cut,index,plan,path){
  const frame=sourceFrame(cut,index);
  const result=await page.evaluate(async({frame,path,width,height,lens,pass,splitAt,dividerPx})=>{
    const stage=window.__MACROFRAME__,canvas=document.querySelector('#gl-stage');
    const gl=canvas.getContext('webgl2');
    function assertCanvas(){
      if(gl.isContextLost() || gl.drawingBufferWidth!==width || gl.drawingBufferHeight!==height ||
        gl.drawingBufferColorSpace!=='srgb')throw Error('Expected an sRGB WebGL canvas at movie resolution');
    }
    function read(){
      const bytes=new Uint8Array(width*height*4);
      gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      const code=gl.getError();
      if(code!==gl.NO_ERROR)throw Error('WebGL readback failed at '+frame+' (GL '+code+')');
      return bytes;
    }
    if(pass==='split'){
      stage.setStraight(true);
      stage.setFrame(frame,lens);
      assertCanvas();
      const left=path?read():null;
      const leftPng=path?null:canvas.toDataURL();
      stage.setStraight(false);
      stage.setFrame(frame,lens);
      assertCanvas();
      const {fps,frameMs,...state}=stage.getTelemetry();
      if(!path)return {state,leftPng,rightPng:canvas.toDataURL(),splitAt,dividerPx};
      const right=read();
      const stride=width*4,splitX=Math.round(width*splitAt),splitByte=splitX*4;
      const halfLo=Math.max(0,splitX-Math.floor(dividerPx/2));
      const halfHi=Math.min(width,halfLo+dividerPx);
      for(let y=0;y<height;y++){
        const row=y*stride;
        if(splitByte>0)right.set(left.subarray(row,row+splitByte),row);
        if(dividerPx>0){
          for(let x=halfLo;x<halfHi;x++){
            const o=row+x*4;
            right[o]=Math.round(right[o]*0.35+230*0.65);
            right[o+1]=Math.round(right[o+1]*0.35+230*0.65);
            right[o+2]=Math.round(right[o+2]*0.35+230*0.65);
            right[o+3]=255;
          }
        }
      }
      const response=await fetch(path,{method:'POST',body:new Blob([right])});
      if(!response.ok)throw Error('Unable to send frame');
      return {state};
    }
    stage.setFrame(frame,lens);
    const {fps,frameMs,...state}=stage.getTelemetry();
    assertCanvas();
    if(!path)return {state,png:canvas.toDataURL()};
    // Allocate per frame so V8 accounts for the external bytes and collects
    // spent Blob bodies before Chromium reaches its in-memory Blob limit.
    const bytes=read();
    // A typed-array body also gets serialized onto the browser debug channel.
    // A Blob keeps this 32 MiB transfer on the local socket alone.
    const response=await fetch(path,{method:'POST',body:new Blob([bytes])});
    if(!response.ok)throw Error('Unable to send frame');
    return {state};
  },{frame,path,width:plan.width,height:plan.height,lens:lensAt(cut,index),
    pass:cut.pass,splitAt:cut.splitAt??0.5,dividerPx:cut.dividerPx??0});
  const s=result.state;
  assert(s.shotId===cut.scene && s.theme===cut.theme && s.ready && !s.playing && s.inspector===(cut.pass==='focusMap') &&
    s.lesson===cut.lesson && s.straight===(cut.pass==='faceOn') && !s.reducedMotion && Math.abs(s.frame-frame)<.0051,
    'Player seek failed for frame '+index);
  return result;
}

function selectPosterFrame(plan){
  let best=null,bestDist=Infinity;
  const selected=new Set([...plan.stills,...plan.parity]);
  for(const cut of plan.cuts){
    const begin=Math.max(plan.from,cut.first),end=Math.min(plan.to,cut.first+cut.count);
    if(begin>=end)continue;
    for(let i=begin;i<end;i++){
      if(plan.stillsOnly && !selected.has(i))continue;
      const d=Math.abs(sourceFrame(cut,i)-96);
      if(d<bestDist){bestDist=d;best=i}
    }
  }
  return best??plan.from;
}

async function renderCuts({browser,pipe,plan,out,video,webp,webm,report,file,raw,posterTarget,posterHolder},checking=false){
  const {width,height,renderer,from,to,stills,parity,stillsOnly}=plan;
  const selected=[...new Set([...stills,...parity])].sort((a,b)=>a-b);
  let error;
  async function run(cut,visit){
    const page=await browser.newPage({viewport:{width:width/2,height:height/2},deviceScaleFactor:2,
      reducedMotion:'no-preference',serviceWorkers:'block'});
    page.on('pageerror',e=>{error=e});
    page.on('requestfailed',r=>{error=Error(r.url().split('/').at(-1)+' '+r.failure()?.errorText)});
    page.on('console',m=>{if(m.type()==='error')error=Error(m.text())});
    try{
      const device=await openPlayer(page,pipe.url,cut,plan);
      assert(device.toLowerCase().includes(renderer),'Requested '+renderer+', got '+device);
      report.device??=device;
      assert.equal(report.device,device,'Renderer changed');
      await visit(page);
      if(error)throw error;
    }catch(err){throw error??err}
    finally{await page.close()}
  }
  for(const cut of plan.cuts){
    const begin=Math.max(from,cut.first),end=Math.min(to,cut.first+cut.count);
    const wanted=selected.filter(i=>i>=begin && i<end);
    if(begin>=end || (stillsOnly && !wanted.length))continue;
    if(checking){
      // Seek in reverse order on a new page, independent of the film pass.
      const checks=wanted.filter(i=>parity.includes(i)).reverse();
      if(checks.length)await run(cut,async page=>{
        for(const i of checks){
          const res=await seek(page,cut,i,plan);
          const sample=report.samples[i];
          assert.deepEqual(res.state,sample.state,'Player telemetry mismatch at frame '+i);
          const src=cut.pass==='split'
            ?{leftPng:res.leftPng,rightPng:res.rightPng,splitAt:res.splitAt,dividerPx:res.dividerPx}
            :res.png;
          comparePlayer(src,plan,video && file,i,sample,out);
        }
      });
      continue;
    }
    console.log(cut.scene,cut.theme,'frames',begin,'to',end-1);
    await run(cut,async page=>{
      async function draw(i){
        const {state}=await seek(page,cut,i,plan,pipe.expect(i));
        pipe.check();
        if(error)throw error;
        if(plan.poster && i===posterTarget)posterHolder.frame=Buffer.from(pipe.frame);
        if(video)await video.write(pipe.frame);
        if(webp)await webp.write(pipe.frame);
        if(webm)await webm.write(pipe.frame);
        if(raw!==undefined){
          let pos=0;
          while(pos<pipe.frame.length)pos+=writeSync(raw,pipe.frame,pos,pipe.frame.length-pos);
        }
        if(wanted.includes(i)){
          const sample=report.samples[i]={frame:sourceFrame(cut,i),state,rgbaBottomUpSha256:hash(pipe.frame)};
          if(stills.includes(i)){
            sample.file='frame-'+String(i).padStart(6,'0')+'.png';
            still(pipe.frame,plan,join(out,sample.file));
          }
        }
      }
      if(stillsOnly){for(const i of wanted)await draw(i)}
      else for(let i=begin;i<end;i++)await draw(i);
    });
  }
}

export async function movie({project,root,args,chromium,executablePath}){
  const edit=readFileSync(resolve(args.edit));
  const plan=planMovie(JSON.parse(edit),project,args);
  const out=resolve(args.out),file=join(out,'movie.partial.mp4'),webmFile=join(out,'movie.partial.webm');
  const report={digest:project.digest,editSha256:hash(edit),...plan,samples:{}};
  mkdirSync(dirname(out),{recursive:true});
  mkdirSync(out);
  const started=performance.now();
  const pipe=await transport(root,project,plan);
  const posterTarget=plan.poster?selectPosterFrame(plan):null;
  const posterHolder={frame:null};
  let browser,video,webp,webm,raw;
  try{
    const flags=['--force-color-profile=srgb','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
    if(plan.renderer==='metal')flags.push('--enable-gpu','--use-angle=metal');
    browser=await launchHeadlessShell(chromium,executablePath,flags);
    if(plan.raw)raw=openSync(join(out,'frames.partial.rgba'),'wx',0o600);
    else if(!plan.stillsOnly)video=encoder(plan,file,args.audio && resolve(args.audio));
    if(plan.webp)webp=webpEncoder(plan,out);
    if(plan.webm)webm=webmEncoder(plan,webmFile);
    const job={browser,pipe,plan,out,video,webp,webm,report,file,raw,posterTarget,posterHolder};
    await renderCuts(job);
    if(video)report.video=await video.finish();
    if(webp)report.webp=await webp.finish();
    if(webm)report.webm=await webm.finish();
    if(plan.poster){
      assert(posterHolder.frame,'Poster frame '+posterTarget+' was not rendered');
      report.poster=writePoster(posterHolder.frame,plan,out);
    }
    if(plan.parity.length)await renderCuts(job,true);
    pipe.check();
  }finally{
    if(raw!==undefined)closeSync(raw);
    pipe.close();
    await Promise.all([video?.stop(),webp?.stop(),webm?.stop(),browser?.close()]);
  }
  report.elapsedSeconds=(performance.now()-started)/1000;
  if(video)renameSync(file,join(out,'movie.mp4'));
  if(webm)renameSync(webmFile,join(out,'movie.webm'));
  if(plan.raw){
    renameSync(join(out,'frames.partial.rgba'),join(out,'frames.rgba'));
    report.pixels={file:'frames.rgba',format:'rgba8',origin:'bottom-left',transfer:'srgb',stride:plan.width*4};
  }
  writeFileSync(join(out,'movie.json'),JSON.stringify(report,null,2)+'\n');
  console.log('Rendered',out,report.device,report.elapsedSeconds.toFixed(1)+'s');
  return report;
}
