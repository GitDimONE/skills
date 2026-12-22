import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateSync} from 'node:zlib';
import {test} from 'node:test';
import {compileNativeHelper, createOutput, inspectNative, regions} from './native.mjs';
import {nativeLayers} from './native-import.mjs';
import {scaffoldNativeRecipe} from './native-recipe.mjs';
import {build} from './project.mjs';

const plan={width:4,height:4,areas:[{name:'detail',rect:[1,1,2,2]}]};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function makePng(width, height, rgb) {
  const chunk = (type, data) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * (stride + 1) + 1 + x * 3;
      scanlines[i] = rgb[0];
      scanlines[i + 1] = rgb[1];
      scanlines[i + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('sRGB', Buffer.from([0])),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('pace and receipt options stay within window review scope',()=>{
  const parse=overrides=>JSON.parse(regions({...plan,...overrides},false,true));
  assert.equal(parse().intervalMs,0);
  assert.equal(parse().receipt,false);
  assert.equal(parse({samples:60,intervalMs:500,receipt:true}).samples,60);
  assert.equal(parse({samples:2,intervalMs:29999}).intervalMs,29999);
  assert.throws(()=>parse({samples:61}),/1–60/);
  assert.throws(()=>parse({samples:4,intervalMs:10000}),/30-second/);
  assert.throws(()=>parse({samples:2,intervalMs:0.5}),/whole-number/);
  assert.throws(()=>parse({samples:2,intervalMs:-1}),/whole-number/);
  assert.throws(()=>parse({samples:2,intervalMs:30000}),/whole-number/);
  assert.throws(()=>parse({intervalMs:500}),/only for window review bursts/);
  assert.throws(()=>regions({...plan,intervalMs:500}),/only for window review bursts/);
  assert.throws(()=>parse({receipt:'true'}),/only in window review mode/);
  assert.throws(()=>regions({...plan,receipt:true}),/only in window review mode/);
});

test('window capture requires pins and a review burst permits one strict crop',()=>{
  const pinned={...plan.areas[0],sha256:'0'.repeat(64)};
  assert.throws(()=>regions(plan,true),/Pin each/);
  assert.doesNotThrow(()=>regions({...plan,areas:[pinned]},true));
  assert.throws(()=>regions({...plan,samples:2,areas:[pinned]},false,true),/single unpinned area/);
  assert.throws(()=>regions({...plan,areas:[{name:'full',rect:[0,0,4,4]}]},false,true),/strict crop/);
});

test('native cadence, private receipt, and pinned file import', {skip:process.platform!=='darwin'},()=>{
  const scratch=resolve('.smoke-tmp/native-dev');
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const run=mkdtempSync(join(scratch,'test-'));
  const options={cwd:run,env:{...process.env,TMPDIR:run}};
  const review=join(run,'review');
  const pinned=join(run,'pinned');
  const rejected=join(run,'rejected');
  for(const output of [review,pinned,rejected]) createOutput(output,true);

  const source=fileURLToPath(new URL('./native.m',import.meta.url));
  const harness=join(run,'test.m');
  const bin='./native-test';
  writeFileSync(harness,`#define main captureMain
#include ${JSON.stringify(relative(run,source))}
#undef main
#include <assert.h>

int main(int argc, const char **argv) {
    if (argc == 5) return captureMain(argc,argv);
    @autoreleasepool {
        assert(argc == 2);
        assert(nextSampleTime(100,100,100.25,0) == 100.25);
        assert(nextSampleTime(100,100,100.125,0.5) == 100.5);
        assert(nextSampleTime(100,100.875,100.875,0.5) == 101.5);
        assert(nextSampleTime(100,100.5,102.125,0.5) == 102.5);
        assert(nextSampleTime(100,104.75,104.75,0.5) == 105);

        umask(S_IRWXG | S_IRWXO);
        NSString *output = @(argv[1]);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context = CGBitmapContextCreate(NULL,4,4,8,0,space,
            kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGContextSetRGBFillColor(context,1,0,0,1);
        CGContextFillRect(context,CGRectMake(0,0,4,4));
        CGImageRef image = CGBitmapContextCreateImage(context);
        NSURL *url = [NSURL fileURLWithPath:[output stringByAppendingPathComponent:@"synthetic.png"]];
        CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)url,CFSTR("public.png"),1,NULL);
        CGImageDestinationAddImage(dst,image,NULL);
        assert(CGImageDestinationFinalize(dst));
        CFRelease(dst);

        NSDictionary *plan = @{@"width": @4, @"height": @4, @"intervalMs": @500,
            @"areas": @[@{@"name": @"detail", @"rect": @[@1,@1,@2,@2]}]};
        NSArray *crops = saveRegions(image,plan,output,@"-000-000000",YES);
        saveReceipt(plan,output,@"example.synthetic",@[@{@"index": @0, @"deliveryMs": @0, @"crops": crops}]);
        CGImageRelease(image);
        CGContextRelease(context);
        CGColorSpaceRelease(space);
    }
}
`,{mode:0o600});
  execFileSync('/usr/bin/clang',['-Werror','-fobjc-arc','-mmacosx-version-min=14.0',
    '-framework','AppKit','-framework','ScreenCaptureKit','-framework','CoreGraphics','-framework','ImageIO',
    'test.m','-o',bin],options);
  execFileSync(bin,['review'],options);

  const crop=readFileSync(join(review,'detail-000-000000.png'));
  const receiptPath=join(review,'review-receipt.json');
  assert.equal(statSync(review).mode&0o777,0o700);
  assert.equal(statSync(receiptPath).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(readFileSync(receiptPath,'utf8')),{
    schemaVersion:1,
    bundleIdentifier:'example.synthetic',
    windowPixelDimensions:[4,4],
    intervalMs:500,
    samples:[{index:0,deliveryMs:0,crops:[{rect:[1,1,2,2],pixelDimensions:[2,2],sha256:digest(crop)}]}],
  });
  assert.deepEqual([crop.readUInt32BE(16),crop.readUInt32BE(20)],[2,2]);

  const input='review/synthetic.png';
  const matching={...plan.areas[0],sha256:digest(crop)};
  execFileSync(bin,['file',input,'pinned',regions({...plan,areas:[matching]})],options);
  assert.deepEqual(readdirSync(pinned),['detail.png']);
  assert.deepEqual(readFileSync(join(pinned,'detail.png')),crop);

  const mismatching={name:'second',rect:[2,2,1,1],sha256:'0'.repeat(64)};
  const mismatch=spawnSync(bin,['file',input,'rejected',regions({...plan,areas:[matching,mismatching]})],{...options,encoding:'utf8'});
  assert.equal(mismatch.status,1);
  assert.match(mismatch.stderr,/Unreviewed crop/);
  assert.deepEqual(readdirSync(rejected),[]);
});

test('inspectNative file mode reports pixel dimensions without extra files', ()=>{
  const scratch=resolve('.smoke-tmp/native-dev');
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(scratch,'inspect-'));
  try {
    const file=join(dir,'sample.png');
    writeFileSync(file,makePng(120,80,[20,30,40]));
    const result=inspectNative('file',file);
    assert.deepEqual(result,{mode:'file',input:file,pixelDimensions:[120,80]});
    assert.deepEqual(readdirSync(dir),['sample.png']);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

test('compileNativeHelper compiles once and reuses cached binary', {skip:process.platform!=='darwin'}, ()=>{
  const scratch=resolve('.smoke-tmp/native-dev');
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const tmp=mkdtempSync(join(scratch,'cache-'));
  try {
    const modUrl=new URL('./native.mjs',import.meta.url).href;
    const script=`
      import {statSync} from 'node:fs';
      import assert from 'node:assert/strict';
      import {compileNativeHelper} from ${JSON.stringify(modUrl)};
      const first=compileNativeHelper();
      assert.equal(first.cached,false);
      const mtime1=statSync(first.bin).mtimeMs;
      const second=compileNativeHelper();
      assert.equal(second.cached,true);
      assert.equal(second.bin,first.bin);
      const mtime2=statSync(second.bin).mtimeMs;
      assert.equal(mtime2,mtime1);
      console.log(JSON.stringify({bin:first.bin,mtime1,mtime2}));
    `;
    const out=execFileSync(process.execPath,['--input-type=module','-e',script],{
      env:{...process.env,TMPDIR:tmp},
      encoding:'utf8',
    });
    const parsed=JSON.parse(out.trim());
    assert.equal(parsed.mtime1,parsed.mtime2);
    assert(parsed.bin.startsWith(join(tmp,'macroframe-native-cache')));
  } finally {
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('scaffoldNativeRecipe writes valid recipe, auto-fills receipt, passes nativeLayers and build', async ()=>{
  const scratch=resolve('.smoke-tmp/native-dev');
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(scratch,'recipe-'));
  try {
    // 1. Standard before/after + receipt auto-fill check (120x80 @ dpr 2)
    const before=makePng(120,80,[24,26,30]);
    const after=makePng(120,80,[32,36,42]);
    writeFileSync(join(dir,'before.png'),before);
    writeFileSync(join(dir,'after.png'),after);
    writeFileSync(join(dir,'review-receipt.json'),JSON.stringify({
      schemaVersion:1,
      bundleIdentifier:'org.test.SampleApp',
      windowPixelDimensions:[200,140],
      intervalMs:250,
      samples:[
        {index:0,deliveryMs:0,crops:[{rect:[10,20,120,80],pixelDimensions:[120,80],sha256:digest(before)}]},
        {index:1,deliveryMs:255.5,crops:[{rect:[10,20,120,80],pixelDimensions:[120,80],sha256:digest(after)}]},
      ],
    },null,2));

    const out=join(dir,'recipe.json');
    const scaffolded=scaffoldNativeRecipe({dir,out,appearance:'dark',dpr:2});
    assert.equal(scaffolded.recipe.bundleIdentifier,'org.test.SampleApp');
    assert.deepEqual(scaffolded.recipe.windowPixelDimensions,[200,140]);
    assert.equal(scaffolded.recipe.parent,'before');
    assert.equal(scaffolded.recipe.commit,'after');
    assert.deepEqual(scaffolded.recipe.frames.before.rect,[10,20,120,80]);
    assert.equal(scaffolded.recipe.frames.before.sample,0);
    assert.equal(scaffolded.recipe.frames.before.deliveryMs,0);
    assert.equal(scaffolded.recipe.frames.after.sample,1);
    assert.equal(scaffolded.recipe.frames.after.deliveryMs,255.5);

    const layers=nativeLayers(dir,{standard:'native-crops',path:'recipe.json',sha256:scaffolded.sha256},'hero','dark');
    assert(layers.has('parent.png'));
    assert(layers.has('state-commit.png'));
    assert(layers.has('meta.json'));
    const meta=JSON.parse(layers.get('meta.json').toString('utf8'));
    assert.equal(meta.flatCommit,true);
    assert(meta.heroSharpRects.control);

    // 2. Full project build verification with persistentPlate: true and pointer: true
    const buildSrc=mkdtempSync(join(scratch,'build-'));
    const siteRoot=join(buildSrc,'site');
    const beforeWide=makePng(1200,800,[24,26,30]);
    const afterWide=makePng(1200,800,[32,36,42]);
    writeFileSync(join(buildSrc,'before.png'),beforeWide);
    writeFileSync(join(buildSrc,'after.png'),afterWide);
    const wideOut=join(buildSrc,'recipe.json');
    const wide=scaffoldNativeRecipe({dir:buildSrc,out:wideOut,bundle:'org.test.BuildApp',appearance:'dark',dpr:2});
    const wideLayers=nativeLayers(buildSrc,{standard:'native-crops',path:'recipe.json',sha256:wide.sha256},'focus','dark');
    const layerDir=join(siteRoot,'layers','focus','dark');
    mkdirSync(layerDir,{recursive:true});
    for(const [name,bytes] of wideLayers){
      writeFileSync(join(layerDir,name),bytes);
    }
    const spec={
      title:'Native Build Test',
      version:'v1',
      themes:['dark'],
      shots:[{
        id:'focus',
        title:'Focus',
        persistentPlate:true,
        pointer:true,
        zoom:1.4,
        move:{name:'push',travel:[0,0,0.08],beats:[0,48,96,143]},
        capture:{source:{standard:'native-crops',path:'recipe.json',sha256:wide.sha256}},
      }],
    };
    const project=await build(siteRoot,spec,true,buildSrc);
    assert.equal(project.shots.length,1);
    assert(project.checks['focus:dark'].cursorSamples>0);
    rmSync(buildSrc,{recursive:true,force:true});
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

test('scaffoldNativeRecipe rejects non-3:2 PNG with clear error', ()=>{
  const scratch=resolve('.smoke-tmp/native-dev');
  mkdirSync(scratch,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(scratch,'bad-ratio-'));
  try {
    writeFileSync(join(dir,'before.png'),makePng(100,100,[10,10,10]));
    assert.throws(
      ()=>scaffoldNativeRecipe({dir,out:join(dir,'recipe.json'),dpr:2}),
      /3:2/
    );
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
