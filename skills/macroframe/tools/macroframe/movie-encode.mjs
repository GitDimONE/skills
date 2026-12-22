import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream,mkdtempSync,readFileSync,rmSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fps} from './movie-edit.mjs';

export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function hashFile(path){
  const h=createHash('sha256');
  for await(const bytes of createReadStream(path))h.update(bytes);
  return h.digest('hex');
}

const rate=48000,samples=rate/fps;
const flags=['-v','error','-nostdin','-n'];
const input=({width,height})=>['-f','rawvideo','-pixel_format','rgba','-video_size',width+'x'+height,
  '-framerate',String(fps),'-i','pipe:0'];
const color='setparams=color_primaries=bt709:color_trc=iec61966-2-1';
const yuvFilter='vflip,scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=lanczos+accurate_rnd,'+
  'format=yuv420p,'+color+':range=tv:colorspace=bt709';
const probe=(path,format=[])=>JSON.parse(execFileSync('ffprobe',['-v','error',...format,'-show_streams',
  '-of','json',path],{encoding:'utf8'})).streams;

export function still(frame,plan,path){
  execFileSync('ffmpeg',[...flags,...input(plan),'-vf','vflip,'+color+':range=full:colorspace=gbr',
    '-frames:v','1','-c:v','png',path],
    {input:frame});
}

// Splice two bottom-up RGBA8 frames vertically at splitAt with an optional centered neutral hairline.
export function compositeSplitRGBA(leftRGBA,rightRGBA,width,height,splitAt=0.5,dividerPx=0){
  const stride=width*4,size=stride*height;
  assert.equal(leftRGBA.length,size,'Expected left RGBA frame size '+size);
  assert.equal(rightRGBA.length,size,'Expected right RGBA frame size '+size);
  const out=Buffer.allocUnsafe(size);
  const splitX=Math.round(width*splitAt),splitByte=splitX*4;
  const halfLo=Math.max(0,splitX-Math.floor(dividerPx/2));
  const halfHi=Math.min(width,halfLo+dividerPx);
  for(let y=0;y<height;y++){
    const row=y*stride;
    if(splitByte>0)leftRGBA.copy(out,row,row,row+splitByte);
    if(splitByte<stride)rightRGBA.copy(out,row+splitByte,row+splitByte,row+stride);
    if(dividerPx>0){
      for(let x=halfLo;x<halfHi;x++){
        const o=row+x*4;
        out[o]=Math.round(out[o]*0.35+230*0.65);
        out[o+1]=Math.round(out[o+1]*0.35+230*0.65);
        out[o+2]=Math.round(out[o+2]*0.35+230*0.65);
        out[o+3]=255;
      }
    }
  }
  return out;
}

export function writePoster(frame,plan,outDir){
  const pngPath=join(outDir,'poster.png');
  still(frame,plan,pngPath);
  const pngBytes=readFileSync(pngPath);
  const result={png:{file:'poster.png',sha256:hash(pngBytes),bytes:pngBytes.length}};
  const webpPath=join(outDir,'poster.webp');
  try{
    execFileSync('cwebp',['-q','88','-quiet',pngPath,'-o',webpPath]);
    const webpBytes=readFileSync(webpPath);
    result.webp={file:'poster.webp',sha256:hash(webpBytes),bytes:webpBytes.length};
  }catch(err){
    if(err?.code!=='ENOENT')throw err;
  }
  return result;
}

export function webpEncoder(plan,outDir){
  const stage=mkdtempSync(join(outDir,'.webp-frames-'));
  const outFile=resolve(outDir,'movie.webp');
  const names=[];
  let index=0,count=0;
  return {
    async write(frame){
      if(index%3===0){
        const name='f-'+String(count).padStart(6,'0')+'.png';
        still(frame,plan,join(stage,name));
        names.push(name);
        count++;
      }
      index++;
    },
    async finish(){
      try{
        assert(count>0,'No frames captured for animated WebP');
        try{
          execFileSync('img2webp',['-loop','0','-lossy','-q','80','-m','4','-d','50',...names,'-o',outFile],
            {cwd:stage});
        }catch(err){
          if(err?.code!=='ENOENT')throw err;
          execFileSync('ffmpeg',['-v','error','-nostdin','-y','-framerate','20','-i',join(stage,'f-%06d.png'),
            '-loop','0','-c:v','libwebp_anim','-q:v','75','-compression_level','4',outFile]);
        }
        return {file:'movie.webp',sha256:await hashFile(outFile),bytes:statSync(outFile).size,frames:count,fps:20};
      }finally{
        rmSync(stage,{recursive:true,force:true});
      }
    },
    async stop(){
      rmSync(stage,{recursive:true,force:true});
    }
  };
}

export function webmEncoder(plan,file){
  const {from,to}=plan;
  const args=[...flags,...input(plan),'-vf',yuvFilter,'-c:v','libvpx-vp9','-crf','30','-b:v','0',
    '-row-mt','1','-threads','4',file];
  const child=spawn('ffmpeg',args,{stdio:['pipe','ignore','inherit']});
  let failure;
  child.stdin.on('error',e=>{failure=e});
  const closed=new Promise(resolve=>{
    child.once('error',e=>{failure=e});
    child.once('close',resolve);
  });
  return {
    async write(frame){
      if(failure)throw failure;
      await new Promise((resolve,reject)=>child.stdin.write(frame,e=>e?reject(e):resolve()));
    },
    async finish(){
      child.stdin.end();
      const code=await closed;
      if(failure)throw failure;
      assert.equal(code,0,'FFmpeg WebM encode did not complete');
      const [v]=probe(file);
      assert(v?.codec_name==='vp9' && v.width===plan.width && v.height===plan.height,
        'Incorrect encoded WebM video stream');
      return {file:'movie.webm',sha256:await hashFile(file),bytes:statSync(file).size,frames:to-from,codec:'vp9'};
    },
    async stop(){
      child.stdin.destroy();
      if(child.exitCode===null && child.signalCode===null)child.kill();
      await closed;
    }
  };
}

// Independently decode the player's PNG and, if present, the compressed frame.
// Exact identity applies to the raw feed. Report H.264 error in RGB code values.
export function comparePlayer(src,plan,file,index,sample,out){
  const size=plan.width*plan.height*4;
  function decode(args){
    const bytes=execFileSync('ffmpeg',[...flags,...args,'-frames:v','1','-vf','vflip','-pix_fmt','rgba',
      '-f','rawvideo','pipe:1'],{maxBuffer:size+65536});
    assert.equal(bytes.length,size);
    return bytes;
  }
  // At UHD, image2pipe can wait for EOF on stdin while the synchronous
  // parent is waiting for stdout. Give the decoder a seekable, private PNG.
  function decodePng(dataUrl,tag){
    const path=join(out,tag+'.png');
    writeFileSync(path,Buffer.from(dataUrl.split(',')[1],'base64'),{flag:'wx',mode:0o600});
    try{return decode(['-i',path])}finally{unlinkSync(path)}
  }
  let player;
  if(typeof src==='string'){
    player=decodePng(src,'.player-'+index);
  }else if(src && typeof src==='object' && src.leftPng && src.rightPng){
    const left=decodePng(src.leftPng,'.player-'+index+'-l');
    const right=decodePng(src.rightPng,'.player-'+index+'-r');
    player=compositeSplitRGBA(left,right,plan.width,plan.height,src.splitAt,src.dividerPx);
  }else{
    assert.fail('Invalid player parity source at frame '+index);
  }
  sample.playerSha256=hash(player);
  assert.equal(sample.playerSha256,sample.rgbaBottomUpSha256,'Player pixels differ at frame '+index);
  if(!file)return;
  const encoded=decode(['-ss',String((index-plan.from)/fps),'-i',file]);
  let absolute=0,squares=0;
  for(let i=0;i<size;i++)if(i%4!==3){
    const d=encoded[i]-player[i];
    absolute+=Math.abs(d);
    squares+=d*d;
  }
  const count=size*3/4;
  sample.videoRgbMae=absolute/count;
  sample.videoRgbPsnrDb=squares?10*Math.log10(255**2*count/squares):null;
}

export function encoder(plan,file,audio){
  const {from,to}=plan;
  const preset=plan.preset??'master';
  const crf=plan.crf??(preset==='web'?21:15);
  const encoderPreset=plan.encoderPreset??(preset==='web'?'slow':'veryfast');
  const args=[...flags,...input(plan)];
  if(audio){
    const [stream]=probe(audio,['-f','wav']);
    assert(stream?.codec_name.startsWith('pcm_') && Number(stream.sample_rate)===rate &&
      [1,2].includes(stream.channels),'Expected a mono or stereo 48 kHz PCM WAV mix');
    assert(stream.time_base==='1/'+rate && stream.duration_ts>=to*samples,'Audio ends before the selected range');
    args.push('-f','wav','-i',audio,'-map','0:v','-map','1:a',
      '-af','atrim=start_sample='+from*samples+':end_sample='+to*samples+',asetpts=PTS-STARTPTS',
      '-c:a','aac','-b:a','256k');
  }
  // Preserve the sRGB transfer. Convert full-range RGB to limited-range YUV
  // with the Rec.709 matrix, and signal both explicitly in the MP4 and H.264.
  args.push('-vf',yuvFilter,'-c:v','libx264','-preset',encoderPreset);
  if(preset==='web')args.push('-profile:v','high');
  args.push('-threads','6','-crf',String(crf),'-movflags','+faststart+write_colr',file);
  const child=spawn('ffmpeg',args,{stdio:['pipe','ignore','inherit']});
  let failure;
  child.stdin.on('error',e=>{failure=e});
  const closed=new Promise(resolve=>{
    child.once('error',e=>{failure=e});
    child.once('close',resolve);
  });
  return {
    async write(frame){
      if(failure)throw failure;
      await new Promise((resolve,reject)=>child.stdin.write(frame,e=>e?reject(e):resolve()));
    },
    async finish(){
      child.stdin.end();
      const code=await closed;
      if(failure)throw failure;
      assert.equal(code,0,'FFmpeg did not complete');
      const [v,a]=probe(file);
      assert(v.codec_name==='h264' && v.pix_fmt==='yuv420p' && v.width===plan.width && v.height===plan.height &&
        v.avg_frame_rate===fps+'/1' && Number(v.nb_frames)===to-from,'Incorrect encoded video or frame count');
      assert(v.color_range==='tv' && v.color_space==='bt709' && v.color_transfer==='iec61966-2-1' &&
        v.color_primaries==='bt709','Missing movie color tags');
      assert(audio ? a?.codec_name==='aac' && Number(a.sample_rate)===rate &&
        Math.abs(Number(a.duration)-(to-from)/fps)<1024/rate : !a,'Incorrect audio stream or duration');
      return {sha256:await hashFile(file),bytes:statSync(file).size,preset,crf,encoderPreset,
        codec:v.codec_name,frames:Number(v.nb_frames),duration:Number(v.duration),
        pixelFormat:v.pix_fmt,range:v.color_range,matrix:v.color_space,transfer:v.color_transfer,primaries:v.color_primaries,
        audio:a?{codec:a.codec_name,sampleRate:rate,channels:a.channels,duration:Number(a.duration),
          mixSha256:await hashFile(audio),fromSample:from*samples,toSample:to*samples}:null};
    },
    async stop(){
      child.stdin.destroy();
      if(child.exitCode===null && child.signalCode===null)child.kill();
      await closed;
    }
  };
}
