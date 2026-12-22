#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {dirname,join,resolve} from 'node:path';
import {existsSync,readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {resolveBrowserTools} from '../browser.mjs';
import {build,load,paths} from '../project.mjs';

const version='0.1.0';
const {positionals:[command],values:args}=parseArgs({allowPositionals:true,options:{
  spec:{type:'string',default:'macroframe.spec.json'}, shots:{type:'string'}, themes:{type:'string'},
  out:{type:'string'}, dest:{type:'string'}, url:{type:'string'}, dpr:{type:'string'},
  'cpu-raster':{type:'boolean'}, 'no-cpu-raster':{type:'boolean'},
  edit:{type:'string'}, audio:{type:'string'}, range:{type:'string'}, width:{type:'string'},
  stills:{type:'string'}, parity:{type:'string'}, 'stills-only':{type:'boolean'}, raw:{type:'boolean'}, renderer:{type:'string'},
  preset:{type:'string'}, crf:{type:'string'}, 'encoder-preset':{type:'string'},
  webp:{type:'boolean'}, webm:{type:'boolean'}, poster:{type:'boolean'},
  camera:{type:'string'}, source:{type:'string'}, fixture:{type:'boolean'}, force:{type:'boolean'},
  write:{type:'boolean'}, inspect:{type:'boolean'}, bundle:{type:'string'}, appearance:{type:'string'},
  dir:{type:'string'}, window:{type:'string'}, rect:{type:'string'},
  review:{type:'boolean'}, app:{type:'string'}, input:{type:'string'}, version:{type:'boolean'}, posters:{type:'boolean'}, help:{type:'boolean',short:'h'}
}});
const usage=[
  'macroframe --version',
  'macroframe init [--preset NAME] [--camera NAME] [--out DIR] [--source FILE] [--fixture] [--force]',
  'macroframe native --inspect (--app BUNDLE | --input PNG)',
  'macroframe native (--app BUNDLE | --input PNG) --spec REGIONS --out NEW_DIR [--review]',
  'macroframe native-recipe --dir DIR --out FILE [--bundle ID] [--appearance dark|light] [--dpr N] [--window WxH] [--rect x,y,w,h]',
  'macroframe capture [--spec FILE] [--shots id,id] [--themes name,name] [--cpu-raster | --no-cpu-raster]',
  'macroframe fit [--spec FILE] [--shots id,id] [--themes name,name] [--write]',
  'macroframe <build|verify|evidence|self-test|publish> [--spec FILE] [--shots id,id] [--themes name,name] [--out DIR] [--dpr 1|2] [--posters] [--url URL] [--dest NEW_DIR]',
  'macroframe embed [--spec FILE] --out NEW_DIR',
  'macroframe offline [--spec FILE] --out NEW_FILE.html',
  'macroframe movie --edit FILE --out NEW_DIR [--spec FILE] [--audio MIX.wav] [--range START:END] [--width 3840] [--stills 0,90] [--parity 0,90] [--stills-only|--raw] [--renderer metal|swiftshader] [--preset master|web] [--crf N] [--encoder-preset NAME] [--webp] [--webm] [--poster]',
].join('\n');

const MOVIE_KEYS=['spec','edit','out','audio','range','width','stills','parity','renderer','stills-only','raw',
  'preset','crf','encoder-preset','webp','webm','poster'];

function subset(items,list,key=x=>x){
  if(!list || list==='all')return items;
  return list.split(',').map(name=>{const item=items.find(i=>key(i)===name);if(!item)throw Error('Unknown selection '+name);return item});
}
function parseSize(value){
  if(value===undefined)return undefined;
  const parts=value.split(/[x,]/i).map(Number);
  if(parts.length!==2 || !parts.every(n=>Number.isSafeInteger(n) && n>0))throw Error('Expected --window WxH or W,H');
  return parts;
}
function parseRect(value){
  if(value===undefined)return undefined;
  const parts=value.split(',').map(Number);
  if(parts.length!==4 || !parts.every(Number.isSafeInteger))throw Error('Expected --rect x,y,w,h');
  return parts;
}
async function main(){
  if(args.version)return console.log(version);
  if(args.help || !command)return console.log(usage);
  if((args['cpu-raster'] || args['no-cpu-raster']) && command!=='capture')throw Error('--cpu-raster applies only to DOM capture');
  if(args.raw && command!=='movie')throw Error('--raw applies only to movie export');
  if((args.webp || args.webm || args.poster || args.crf!==undefined || args['encoder-preset']!==undefined) && command!=='movie')
    throw Error('Movie encoding flags apply only to movie export');
  if(command==='self-test'){
    const tests=await (await import('../self-test.mjs')).selfTest();
    return console.log('PASS',tests);
  }
  if(command==='init'){
    const {initProject}=await import('../init.mjs');
    return initProject({
      preset:args.preset,
      camera:args.camera,
      out:args.out??'.',
      source:args.source,
      fixture:Boolean(args.fixture),
      force:Boolean(args.force),
    });
  }
  if(command==='native'){
    if(args.inspect){
      if(Boolean(args.app)===Boolean(args.input))throw Error(usage);
      const {inspectNative}=await import('../native.mjs');
      return inspectNative(args.app?'window':'file',resolve(args.app||args.input));
    }
    if(Boolean(args.app)===Boolean(args.input) || !args.out)throw Error(usage);
    const {native}=await import('../native.mjs');
    return native(args.app?'window':'file',resolve(args.app||args.input),resolve(args.out),resolve(args.spec),args.review);
  }
  if(command==='native-recipe'){
    if(!args.dir || !args.out)throw Error(usage);
    const {scaffoldNativeRecipe}=await import('../native-recipe.mjs');
    return scaffoldNativeRecipe({
      dir:args.dir,
      out:args.out,
      bundle:args.bundle,
      appearance:args.appearance,
      dpr:args.dpr!==undefined?Number(args.dpr):undefined,
      windowSize:parseSize(args.window),
      rect:parseRect(args.rect),
    });
  }
  const file=resolve(args.spec), sourceRoot=dirname(file), spec=load(file);
  const dir=join(sourceRoot,'.smoke-tmp',spec.version);
  const root=join(dir,'site');
  const shots=subset(spec.shots,args.shots,x=>x.id), themes=subset(spec.themes,args.themes);
  const browserTools=()=>resolveBrowserTools({cwd:process.cwd(),sourceRoot});
  if(command==='capture'){
    const {capture}=await import('../capture.mjs');
    await capture({root,sourceRoot,spec,shots,themes,browserTools,cpuRaster:!args['no-cpu-raster']});
    return console.log('Captured or imported',shots.length*themes.length,'scenes');
  }
  if(command==='fit'){
    const {fit}=await import('../fit.mjs');
    return fit({specFile:file,spec,root,shots,themes,write:Boolean(args.write)});
  }
  if(!['build','verify','evidence','publish','offline','embed','movie'].includes(command))throw Error(usage);
  if(command==='offline' && (!args.out || !/\.html$/i.test(args.out) || args.url))
    throw Error('Provide --out NEW_FILE.html for a local standalone release');
  if(command==='embed' && !args.out)
    throw Error('Provide --out NEW_DIR for a fresh embed bundle');
  const project=await build(root,spec,command==='build',sourceRoot);
  if(command==='build')return;
  if(command==='movie'){
    if(!args.edit || !args.out)throw Error(usage);
    const movieArgs=Object.fromEntries(MOVIE_KEYS.filter(k=>args[k]!==undefined).map(k=>[k,args[k]]));
    const {movie}=await import('../movie.mjs');
    return movie({project,root,args:movieArgs,...browserTools()});
  }
  if(command==='publish' || command==='offline' || command==='embed'){
    if(command==='publish' && (!args.dest || existsSync(args.dest)))throw Error('Provide --dest NEW_DIR for a fresh static release');
    const receipt=JSON.parse(readFileSync(join(dir,'verified.json')));
    if(project.digest!==receipt.digest){
      const action=command==='publish'?'publishing':command==='embed'?'embedding':'packing';
      throw Error('Run full verify or evidence on this build before '+action);
    }
    if(command==='offline'){
      const {offline}=await import('../offline.mjs');
      return offline({project,root,out:resolve(args.out)});
    }
    if(command==='embed'){
      const {embed}=await import('../embed.mjs');
      return embed({project,root,out:resolve(args.out)});
    }
    const to=resolve(args.dest);
    mkdirSync(to,{recursive:true});
    for(const rel of ['index.html', ...paths(project)]){
      const output=join(to,rel);
      mkdirSync(dirname(output),{recursive:true});
      copyFileSync(join(root,rel),output);
    }
    return console.log('Published static release',to);
  }
  const out=resolve(args.out??join(dir,command));
  if(args.posters && (args.url || command!=='evidence'))throw Error('Generate posters from local evidence only');
  const {render}=await import('../render.mjs');
  const report=await render({project,root,shots,themes,out,command,...browserTools(),url:args.url,
    dpr:Number(args.dpr??(command==='evidence'?2:1)),posters:args.posters});
  if(!args.url && shots.length===spec.shots.length && themes.length===spec.themes.length &&
      new Set(shots).size===shots.length && new Set(themes).size===themes.length){
    const final=await build(root,spec,Boolean(args.posters),sourceRoot);
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'verified.json'),JSON.stringify({digest:final.digest,scenes:report.scenes.length}));
  }
}
main().catch(err=>{console.error(err.stack);process.exitCode=1});
