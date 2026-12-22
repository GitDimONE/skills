import assert from 'node:assert/strict';

export function cameraFamily(shots,engine){
  const groups=new Map();
  for(const shot of shots){
    const name=shot.cameraGroup;
    assert(name===undefined || (typeof name==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)),
      'Invalid camera group');
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push(shot);
  }
  // All unlabelled studies still form a single, strictly checked set.
  for(const group of groups.values())checkFamily(group,engine);
}

function checkFamily(shots,engine){
  const cameras=shots.map(engine.getShotCamera);
  assert(cameras.every(c=>Object.values(c).some(v=>v!==0)),
    'Flat camera: use the player’s Face on comparison instead');
  for(const [key,spread] of Object.entries({tiltRxDeg:6,tableSpinDeg:10,camRollDeg:5})){
    const a=cameras.map(c=>c[key]);
    assert(a.every(Number.isFinite) && Math.max(...a)-Math.min(...a)<=spread &&
      a.every(v=>Math.sign(v)===Math.sign(a[0]) && Math.abs(v)>=.7*Math.max(...a.map(Math.abs))),
      'Mixed camera family: '+key+'. Reframe using the subject and zoom');
  }
}

// Clip the actual projected quadrilateral to the viewport. Its bounding
// box alone can cover the frame while most of the picture is empty.
function coverage(poly){
  for(const axis of [0,1])for(const edge of [0,1]){
    const next=[];
    for(const [i,p] of poly.entries()){
      const q=poly[(i+1)%poly.length];
      const inside=v=>edge ? v[axis]<=1 : v[axis]>=0;
      if(inside(p))next.push(p);
      if(inside(p)!==inside(q)){
        const t=(edge-p[axis])/(q[axis]-p[axis]);
        next.push(p.map((x,k)=>x+t*(q[k]-x)));
      }
    }
    poly=next;
  }
  return Math.abs(poly.reduce((s,[x,y],i)=>{
    const q=poly[(i+1)%poly.length];
    return s+x*q[1]-y*q[0];
  },0))/2;
}

export function framing(cfg,meta,engine){
  const control=meta.heroSharpRects?.control, region=meta.anchors?.activeRegion;
  const dense=meta.denseForm || cfg.subject==='dense-form' || meta.semantics?.subject==='dense-form';
  const phrase=cfg.emphasis?.mode==='text-sweep';
  const contains=(a,b)=>a && b && a.x<=b.x+1e-6 && a.y<=b.y+1e-6 &&
    a.x+a.w>=b.x+b.w-1e-6 && a.y+a.h>=b.y+b.h-1e-6;
  if(dense){
    const surface=meta.modalRect??meta.panelRect??meta.windowRect;
    assert(contains(surface,region) && contains(region,control) && region.plane===control.plane &&
      region.h>=1.5*control.h && region.w*region.h<.95*surface.w*surface.h,
      'Dense form needs an activeRegion spanning related fields inside the panel');
  }
  const target=dense ? region : phrase ? meta.textRect : region??control??meta.panelRect;
  if(region)assert(['parent','elevated'].includes(region.plane) && region.w>0 && region.h>0 &&
    contains(meta.windowRect,region),'Invalid activeRegion');
  const summary={minCoverage:1,maxMargin:0,minScale:1,maxScale:0};
  for(let i=0;i<=572;i++){
    const f=i/4;
    const project=r=>engine.projectRectUV(cfg,meta,f,r);
    const bounds=q=>[0,1].map(k=>q.map(p=>p[k])).map(a=>[Math.min(...a),Math.max(...a)]);
    const win=project(meta.windowRect);
    const fill=coverage(win);
    const [[wLeft,wRight],[wTop,wBottom]]=bounds(win);
    const windowMargins={left:wLeft,right:1-wRight,top:wTop,bottom:1-wBottom};
    const [marginEdge,margin]=Object.entries(windowMargins).reduce((a,b)=>b[1]>a[1]?b:a);
    assert(fill>=.65,
      `Empty window margin at frame ${f} on ${marginEdge} edge: coverage=${fill.toFixed(3)} (< 0.650), margin=${margin.toFixed(3)} (hint: increase zoom or shift framingCenterUV)`);
    assert(margin<=.16,
      `Empty window margin at frame ${f} on ${marginEdge} edge: margin=${margin.toFixed(3)} (> 0.160), coverage=${fill.toFixed(3)} (hint: increase zoom or shift framingCenterUV)`);
    summary.minCoverage=Math.min(summary.minCoverage,fill);
    summary.maxMargin=Math.max(summary.maxMargin,margin);
    if(!target)continue;
    if(phrase && dense){
      const [[left,right],[top,bottom]]=bounds(project(meta.textRect));
      const pSpan=right-left;
      assert(pSpan>=.28 && pSpan<=.92,
        `Invalid phrase framing at frame ${f}: scale=${pSpan.toFixed(3)} outside [0.280, 0.920] (hint: ${pSpan<.28?'increase':'decrease'} zoom)`);
      const pEdges={left,right:1-right,top,bottom:1-bottom};
      const [pEdge,pVal]=Object.entries(pEdges).reduce((a,c)=>c[1]<a[1]?c:a);
      assert(pVal>=0,
        `Invalid phrase framing clipped on ${pEdge} edge at frame ${f}: margin=${pVal.toFixed(3)} (hint: decrease zoom or shift framingCenterUV)`);
    }
    const q=project(target),[[l,r],[t,b]]=bounds(q);
    const scale=dense ? b-t : phrase ? r-l : Math.max(r-l,b-t);
    const [min,max]=dense ? [.4,.8] : phrase ? [.28,.92] : [.12,.94];
    assert(scale>=min && scale<=max,
      `Active scale at frame ${f} is ${scale.toFixed(3)} outside [${min.toFixed(3)}, ${max.toFixed(3)}] (hint: ${scale<min?'increase':'decrease'} zoom)`);
    if(dense || phrase || region){
      const edges={left:l,right:1-r,top:t,bottom:1-b};
      const [clipEdge,clipVal]=Object.entries(edges).reduce((a,c)=>c[1]<a[1]?c:a);
      assert(clipVal>=0,
        `Clipped active region on ${clipEdge} edge at frame ${f}: margin=${clipVal.toFixed(3)}, scale=${scale.toFixed(3)} (hint: decrease zoom or shift framingCenterUV)`);
    }
    else assert(coverage(q)>0,`Control outside viewport at frame ${f} (hint: adjust framingCenterUV or decrease zoom)`);
    summary.minScale=Math.min(summary.minScale,scale);
    summary.maxScale=Math.max(summary.maxScale,scale);
  }
  if(!target)summary.minScale=summary.maxScale=null;
  return summary;
}
