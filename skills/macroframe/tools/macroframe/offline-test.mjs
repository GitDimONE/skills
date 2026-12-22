import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {launchHeadlessShell,resolveBrowserTools} from './browser.mjs';

const cli=fileURLToPath(new URL('./bin/macroframe.mjs',import.meta.url));
let browserTools=null;
try { browserTools=resolveBrowserTools(); } catch {}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const frameHash=uri=>hash(Buffer.from(uri.split(',')[1],'base64'));

test('standalone release guards, file navigation, offline requests, and pixel parity',{
  skip:!browserTools,
  timeout:300_000,
},async ()=>{
  const {chromium,executablePath}=browserTools;
  const dir=mkdtempSync(join(tmpdir(),'offline-'));
  const release=join(dir,'.smoke-tmp','r1');
  const site=join(release,'site');
  const out=join(dir,'standalone.html');
  const receiptFile=join(release,'verified.json');
  const json=(file,data)=>writeFileSync(file,JSON.stringify(data));
  const themes=['dark','light'];
  const shots=[
    {id:'wide',title:'Wide',persistentPlate:true,
      move:{name:'Push',beats:[0,80,100,143],travel:[0,.02,.4]}},
    {id:'close',title:'Close',persistentPlate:true,canvasModule:'./canvas.js',
      move:{name:'Slide',beats:[0,80,100,143],travel:[.04,0,.2]},
      sequences:{draw:{alpha:[48,56,96,118]}}},
  ];
  const run=(args,expectedError)=>{
    // Verify also renders 720 strip samples across these four views.
    const timeout=args[0]==='verify'?180_000:60_000;
    const result=spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8',timeout});
    assert.ifError(result.error);
    if(expectedError){
      assert.equal(result.status,1,result.stderr);
      assert.match(result.stderr,expectedError);
    }else{
      assert.equal(result.status,0,result.stderr);
    }
  };
  const pack=['offline','--spec','fixture.json','--out',out];
  json(join(dir,'fixture.json'),{title:'Fixture',version:'r1',themes,lightTheme:'light',shots});
  writeFileSync(join(dir,'canvas.js'),`export function createLiveCanvas(canvas) {
    const ctx = canvas.getContext('2d');
    return { render(pose) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'oklab(64% -.05 .12)';
      ctx.fillRect(2 + Math.floor(pose.f * 4) % 20, 3, 9, 10);
    } };
  }`);

  const browser=await launchHeadlessShell(chromium,executablePath);
  try {
    const fixturePage=await browser.newPage();
    const png=async (width,height,seed)=>Buffer.from(await fixturePage.evaluate(({width,height,seed})=>{
      const canvas=document.createElement('canvas');
      canvas.width=width;
      canvas.height=height;
      const ctx=canvas.getContext('2d');
      const pixels=ctx.createImageData(width,height);
      for(let y=0;y<height;y++){
        for(let x=0;x<width;x++){
          const i=(y*width+x)*4;
          pixels.data.set([(x*7+seed)%256,(y*9+seed)%256,(x+y)*5%256,255],i);
        }
      }
      ctx.putImageData(pixels,0,0);
      return canvas.toDataURL().split(',')[1];
    },{width,height,seed}),'base64');
    const parent=[await png(96,64,22),await png(96,64,126)];
    const action=await png(24,16,69);
    await fixturePage.close();
    for(const shot of shots){
      for(const [i,theme] of themes.entries()){
        const base=join(site,'layers',shot.id,theme);
        mkdirSync(join(base,'actions'),{recursive:true});
        const meta={theme,shotId:shot.id,stage:{width:96,height:64,dpr:1},
          windowRect:{x:0,y:0,w:1,h:1},depthMask:false};
        if(shot.canvasModule){
          const rect={x:.25,y:.25,w:.25,h:.25};
          meta.liveCanvas={width:24,height:16,rect};
          meta.actions=[{id:'draw',rect,files:['actions/draw.png']}];
          writeFileSync(join(base,'actions','draw.png'),action);
        }
        json(join(base,'meta.json'),meta);
        writeFileSync(join(base,'parent.png'),parent[i]);
      }
    }

    run(['build','--spec','fixture.json']);
    run(pack,/verified\.json/);
    assert(!existsSync(out));
    run(['verify','--spec','fixture.json']);
    const verified=readFileSync(receiptFile);
    json(receiptFile,{digest:'stale'});
    run(pack,/before packing/);
    assert(!existsSync(out));
    writeFileSync(receiptFile,verified);
    run([...pack,'--url','http://127.0.0.1/'],/local standalone/);
    run(pack);
    const html=readFileSync(out,'utf8');
    run(pack,/EEXIST/);
    assert.equal(readFileSync(out,'utf8'),html);

    const packed=[...html.matchAll(/<script type="application\/octet-stream">([^<]+)<\/script>/g)]
      .map(([,base64])=>base64);
    assert.equal(new Set(packed).size,packed.length);
    for(const image of [...parent,action]){
      assert.equal(packed.filter(item=>item===image.toString('base64')).length,1);
    }
    const report=JSON.parse(readFileSync(join(release,'verify','evidence-report.json')));
    const contract=readFileSync(join(site,'macroframe-contract.json'),'utf8');
    renameSync(site,join(dir,'parked-site'));

    const context=await browser.newContext({
      offline:true,reducedMotion:'reduce',viewport:{width:1440,height:930},serviceWorkers:'block',
    });
    const page=await context.newPage();
    const cdp=await context.newCDPSession(page);
    const foreign=[],errors=[];
    const url=pathToFileURL(realpathSync(out));
    cdp.on('Network.requestWillBeSent',({request})=>{
      const target=new URL(request.url);
      if(target.protocol==='blob:' || target.protocol==='data:')return;
      if(target.protocol==='file:' && target.pathname===url.pathname)return;
      foreign.push(target.protocol);
    });
    await cdp.send('Network.enable');
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())});
    page.on('requestfailed',request=>errors.push(request.failure().errorText));
    const selection=async ()=>{
      await page.waitForFunction(()=>window.__MACROFRAME__?.getTelemetry().ready);
      return page.evaluate(()=>{
        const {shotId,theme,frame,reducedMotion}=window.__MACROFRAME__.getTelemetry();
        return {shotId,theme,frame,reducedMotion};
      });
    };
    await page.goto(url.href+'?shot=close&theme=light');
    assert.deepEqual(await selection(),{shotId:'close',theme:'light',frame:96,reducedMotion:true});
    await page.reload();
    assert.deepEqual(await selection(),{shotId:'close',theme:'light',frame:96,reducedMotion:true});
    await page.goto(url.href+'#shot=wide&theme=light');
    assert.deepEqual(await selection(),{shotId:'wide',theme:'light',frame:96,reducedMotion:true});
    await page.reload();
    assert.deepEqual(await selection(),{shotId:'wide',theme:'light',frame:96,reducedMotion:true});

    const embedded=await page.evaluate(async ()=>{
      const map=JSON.parse(document.getElementById('asset-map').textContent);
      return {
        contract:await (await fetch(map['macroframe-contract.json'])).text(),
        duplicate:map['layers/wide/light/parent.png']===map['layers/close/light/parent.png'],
      };
    });
    assert.deepEqual(embedded,{contract,duplicate:true});

    for(const scene of report.scenes){
      const [shotId,theme]=scene.key.split(':');
      const measured=await page.evaluate(async ({shotId,theme,frames})=>{
        const stage=window.__MACROFRAME__;
        await stage.setShot(shotId);
        await stage.setTheme(theme);
        const canvas=document.getElementById('gl-stage');
        stage.setReducedMotion(true);
        const reduced=canvas.toDataURL();
        stage.setReducedMotion(false);
        stage.pause();
        const gl=canvas.getContext('webgl2');
        const samples=Object.fromEntries(frames.map(frame=>{
          stage.setFrame(frame);
          if(gl.getError())throw Error('Offline WebGL draw error');
          return [frame,canvas.toDataURL()];
        }));
        return {samples,reduced};
      },{shotId,theme,frames:Object.keys(scene.hashes).map(Number)});
      assert.equal(frameHash(measured.reduced),scene.reduced,scene.key+' reduced');
      for(const [frame,uri] of Object.entries(measured.samples)){
        assert.equal(frameHash(uri),scene.hashes[frame],scene.key+' frame '+frame);
      }
    }
    assert.deepEqual(foreign,[]);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});
