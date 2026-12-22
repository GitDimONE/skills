import assert from 'node:assert/strict';
import {proofShader,resolveLens} from './engine.mjs';
import {textSource,measureMatte} from './validate.mjs';

// Use a separate, unfiltered RGBA8 target. This exercises the same GLSL
// as playback before projection, depth of field, reflections or grading.
function draw({shader,w,h,rgb,mask,paint,lamp,poses}){
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const gl=canvas.getContext('webgl2',{antialias:false});
  gl.disable(gl.DITHER);
  const program=gl.createProgram();
  function attach(type,source){
    const s=gl.createShader(type);
    gl.shaderSource(s,source);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(program,s);
  }
  attach(gl.VERTEX_SHADER,`#version 300 es
    void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}`);
  attach(gl.FRAGMENT_SHADER,`#version 300 es
    precision highp float;
    precision highp sampler2D;
    const int uMode=0;
    uniform vec2 uStagePx;
    uniform sampler2D uSource;
    vec2 vStageUv;
    out vec4 result;
    ${shader}
    void main(){
      vStageUv=gl_FragCoord.xy/uStagePx;
      vec3 c=texelFetch(uSource,ivec2(gl_FragCoord.xy),0).rgb;
      result=vec4(surfaceEmphasis(c),1.);
    }`);
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const loc=name=>gl.getUniformLocation(program,name);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  for(const [i,data] of [rgb,mask].entries()){
    gl.activeTexture(gl.TEXTURE0+i);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D,0,i?gl.R8:gl.RGB8,w,h,0,i?gl.RED:gl.RGB,gl.UNSIGNED_BYTE,
      data?Uint8Array.from(atob(data),c=>c.charCodeAt(0)):new Uint8Array(w*h));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.uniform1i(loc(i?'uMatte':'uSource'),i);
  }
  gl.uniform2f(loc('uStagePx'),w,h);
  gl.uniform4f(loc('uTextRect'),0,0,1,1);
  gl.uniform4f(loc('uMatteRect'),0,0,mask?1:0,1);
  gl.uniform3fv(loc('uTextInk'),paint.ink.map(v=>v/255));
  gl.uniform3fv(loc('uTextPaper'),paint.paper.map(v=>v/255));
  gl.uniform4f(loc('uSheen'),Math.tan((lamp.angle-90)*Math.PI/180),lamp.width,lamp.strength,lamp.softness);
  const result=poses.map(({progress,alpha})=>{
    gl.uniform3f(loc('uTextSweep'),progress,alpha,0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    const out=new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,out);
    if(gl.isContextLost() || gl.getError())throw Error('Sheen proof draw failed');
    let bytes='';
    for(let i=0;i<out.length;i+=8192)bytes+=String.fromCharCode(...out.subarray(i,i+8192));
    return btoa(bytes);
  });
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return result;
}

function chroma(data,i){
  const [r,g,b]=[0,1,2].map(k=>data[i+k]/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  const l=Math.cbrt(.41222147*r+.53633254*g+.05144599*b);
  const m=Math.cbrt(.2119035*r+.68069955*g+.10739696*b);
  const s=Math.cbrt(.08830246*r+.28171884*g+.6299787*b);
  return [1.9779985*l-2.4285922*m+.4505937*s,.025904*l+.7827718*m-.8086758*s];
}

export function checkPixels(rgb,mask,w,outputs){
  assert.equal(outputs.length,5);
  const stats=outputs.map((out,index)=>{
    let weight=0,sum=0,maxChroma=0,spill=0;
    assert.equal(out.length,mask.length*4);
    for(let p=0;p<mask.length;p++){
      const i=p*4,j=p*3;
      if([0,1,2].some(k=>out[i+k]!==rgb[j+k])){
        if(!mask[p])spill++;
        const a=chroma(rgb,j),b=chroma(out,i);
        maxChroma=Math.max(maxChroma,Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]));
      }
      const light=out[i]+out[i+1]+out[i+2]-outputs[0][i]-outputs[0][i+1]-outputs[0][i+2];
      if(light>3){weight+=light;sum+=light*(p%w+.5)}
    }
    assert.equal(spill,0,'Off-glyph spill');
    assert(maxChroma<.004,'Non-neutral sheen');
    if(index===0 || index===4)assert(out.equals(outputs[0]),'Endpoint flash');
    else assert(weight>12,'Missing visible highlight');
    return {spill,maxChroma,weight,centroid:weight?sum/weight/w:null};
  });
  const [,left,mid,right]=stats.map(s=>s.centroid);
  assert(left<.4 && left<mid && mid<right && right>.65,'Incomplete or reversing light');
  return stats;
}

export async function sheenProof(page,dir,meta,shot,check,poses){
  const {rect:{w,h},region,channels}=textSource(dir,meta);
  const rgb=channels===3?region:region.filter((_,i)=>i%4!==3);
  const {textPaint:paint,matte}=check;
  let mask;
  if(matte.data){
    const measured=measureMatte(dir,meta,paint);
    assert.deepEqual(matte,measured,'Changed difference matte');
    mask=Buffer.from(measured.data,'base64');
  }else{
    const stroke=paint.ink.map((v,k)=>v-paint.paper[k]);
    const norm=stroke.reduce((a,v)=>a+v*v,0);
    mask=Buffer.alloc(w*h);
    for(let i=0;i<mask.length;i++)
      mask[i]=Number(stroke.reduce((a,v,k)=>a+v*(rgb[3*i+k]-paint.paper[k]),0)/norm>.025);
  }
  const result=await page.evaluate(draw,{shader:proofShader,w,h,rgb:rgb.toString('base64'),mask:matte.data,
    paint,lamp:resolveLens(shot,0).emphasis,poses});
  return checkPixels(rgb,mask,w,result.map(v=>Buffer.from(v,'base64')));
}
