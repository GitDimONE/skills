import {render} from './render.mjs';
import {validateShot} from './validate.mjs';
import * as engine from './engine.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {launchHeadlessShell,resolveBrowserTools} from './browser.mjs';
import {offline} from './offline.mjs';
import {capture} from './capture.mjs';
import {build} from './project.mjs';

let browserTools=null;
try { browserTools=resolveBrowserTools(); } catch {}

test('registered 3x text sweep on both papers, sibling sanitization and rejection of partial labels',{
  skip:!browserTools,
},async()=>{
  const {chromium,executablePath}=browserTools;
  const root=mkdtempSync(join(tmpdir(),'text-'));
  const pin=(path,data)=>{
    writeFileSync(join(root,path),data);
    return {path,sha256:createHash('sha256').update(data).digest('hex')};
  };
  const page=`<!doctype html><script defer src="/words.js"></script><style>
    body { margin:0; background:oklab(95% 0 0); color:oklab(30% .03 .02) }
    @media (prefers-color-scheme:dark) { body { background:oklab(18% 0 0); color:oklab(94% .01 .01) } }
    main { width:600px; height:400px; display:grid; place-content:center }
    label,button { font:32px system-ui; background:inherit; padding:16px; color:inherit; border:0 }
    </style><main><div><label id="run"><span id="a">Two</span> <span id="b"></span></label><button>Next</button></div></main>`;
  const source={...pin('local.html',page),replacements:{PLACEHOLDER:'words'},
    assets:{'/words.js':pin('words.js',`document.getElementById('b').textContent='PLACEHOLDER'`)}};

  const shot={id:'label',title:'A run',persistentPlate:true,
    emphasis:{mode:'text-sweep',beats:[38,95,106,120]},
    move:{name:'Push',beats:[8,62,110,143],travel:[.01,0,.62]}};
  const spec={title:'Proof',version:'v1',themes:['light','dark'],lightTheme:'light',shots:[shot],
    capture:{source,themes:{light:{colorScheme:'light'},dark:{colorScheme:'dark'}},
      stage:{width:600,height:400},windowRect:'main'}};
  const record=control=>{
    shot.capture={heroSharpRects:{control}};
    return capture({spec,root,shots:spec.shots,themes:spec.themes,chromium,executablePath});
  };
  source.assets['/unused.png']=pin('unused.png',Buffer.from('PLACEHOLDER'));
  await assert.rejects(record('#run'),/Unredacted/);
  delete source.assets['/unused.png'];
  spec.forbidden=['PLACEHOLDER'];
  source.assets['/unused.json']=pin('unused.json','"private-literal"');
  spec.forbidden.push('private-literal');
  await assert.rejects(record('#run'),/Unredacted/);
  delete source.assets['/unused.json'];
  await assert.rejects(record('button'),/pressure/);
  await record('#run');
  const dir=join(root,'layers','label','light');
  const metadata=()=>readFileSync(join(dir,'meta.json'),'utf8');
  const original=metadata();
  const meta=JSON.parse(original);
  assert(meta.textInkRect.w>.2 && meta.textRect.w<meta.heroSharpRects.control.w);
  for(const half of ['#a','#b']){
    await assert.rejects(record(half),/complete label/);
    assert.equal(metadata(),original);
  }
  shot.capture={heroSharpRects:{control:'#run'}};
  const release=await build(root,spec,true);
  const check=release.checks['label:light'];
  const {ink,paper}=check.textPaint;
  assert.equal(check.matte.kind,'dom-difference-3x');
  assert(check.matte.count>100);
  for(const zoom of [.65,4])assert.throws(()=>validateShot({...shot,zoom},meta,engine,dir),/margin|scale|Clipped/);
  const hidden=join(dir,'no-ink.png'),originalHidden=readFileSync(hidden);
  writeFileSync(hidden,readFileSync(join(dir,'parent.png')));
  assert.throws(()=>validateShot(shot,meta,engine,dir),/incomplete/);
  writeFileSync(hidden,readFileSync(join(root,'layers','label','dark','no-ink.png')));
  assert.throws(()=>validateShot(shot,meta,engine,dir),/Unregistered/);
  writeFileSync(hidden,originalHidden);
  const report=await render({project:release,root,shots:spec.shots,themes:spec.themes,
    out:join(root,'proof'),command:'verify',chromium,executablePath,dpr:1});
  assert.equal(report.scenes.length,2);
  for(const {sweep,motion} of report.scenes){
    assert.equal(motion.frames,180);
    assert.deepEqual(sweep.slice(0,5).map(s=>Math.round(s.progress*100)),[0,25,55,85,100]);
    assert(sweep.slice(0,5).every(s=>s.spill===0 && s.maxChroma<.004));
  }
  assert(ink[0]<paper[0]);

  // Exercise dark type on a light surface in the real shader. At each
  // pose, compare with the identical frame at Shine zero to exclude
  // camera motion. Only strokes should catch the moving light.
  const out=join(root,'preview.html');
  offline({project:release,root,out});
  const browser=await launchHeadlessShell(chromium,executablePath);
  try {
    const player=await browser.newPage({offline:true,reducedMotion:'no-preference',viewport:{width:960,height:720}});
    await player.goto(pathToFileURL(out).href+'#shot=label&at=38');
    await player.waitForFunction(()=>window.__MACROFRAME__?.getTelemetry().ready);
    const samples=await player.evaluate(()=>{
      const stage=window.__MACROFRAME__,gl=document.querySelector('#gl-stage').getContext('webgl2');
      const {drawingBufferWidth:w,drawingBufferHeight:h}=gl;
      function read(shine) {
        stage.setControls({shine});
        const bytes=new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        return bytes;
      }
      return [38,56,66.5,77,95].map(frame=>{
        stage.setFrame(frame);
        const base=read(0),lit=read(.73);
        let count=0,totalX=0,paper=0;
        for(let i=0;i<base.length;i+=4){
          const diff=lit[i]-base[i];
          if(base[i]>215)paper=Math.max(paper,Math.abs(diff));
          if(diff>12){count++;totalX+=(i/4)%w}
        }
        return {count,x:count?totalX/count/w:0,paper};
      });
    });
    const [before,left,middle,right,after]=samples;
    assert.equal(before.count+after.count,0,'Shine outside the pass');
    assert(samples.every(s=>s.paper<=12),'Light escaped onto the paper');
    assert([left,middle,right].every(s=>s.count>100),'Missing highlight');
    assert(left.x+.04<middle.x && middle.x+.04<right.x,'Shine stalled or restarted');
  } finally {await browser.close()}
});

test('software raster capture repeats the same SVG, glyph and canvas pixels across sessions',{
  skip:!browserTools,
},async()=>{
  const {chromium,executablePath}=browserTools;
  const root=mkdtempSync(join(tmpdir(),'raster-'));
  const html='<!doctype html><style>body{margin:0}main{width:600px;height:400px}'+
    'button{font:32px system-ui}svg{width:89px}</style><main>'+
    '<svg viewBox="0 0 90 90"><circle cx="45" cy="45" r="39" fill="none" stroke="#393" '+
    'stroke-width="3" stroke-dasharray="172 74" transform="rotate(123 45 45)"/></svg>'+
    '<button onclick="this.textContent=\'Saved\'">Save</button><canvas></canvas></main>'+
    '<script>document.querySelector("canvas").getContext("2d").fillText("64 Hz",13.2,40)</script>';
  writeFileSync(join(root,'local.html'),html);
  const shots=[{id:'sample',persistentPlate:true,capture:{heroSharpRects:{control:'button'},
    after:[{op:'click',selector:'button'}]}}];
  const spec={shots,themes:['dark'],capture:{source:{path:'local.html',
    sha256:createHash('sha256').update(html).digest('hex')},stage:{width:600,height:400},windowRect:'main'}};
  async function record(){
    await capture({spec,root,shots,themes:spec.themes,chromium,executablePath,cpuRaster:true});
    return ['parent.png','state-commit.png'].map(name=>
      createHash('sha256').update(readFileSync(join(root,'layers','sample','dark',name))).digest('hex'));
  }
  const first=await record();
  assert.notEqual(first[0],first[1]);
  assert.deepEqual(await record(),first);
});
