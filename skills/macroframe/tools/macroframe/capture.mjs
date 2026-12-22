import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { once } from 'node:events';
import { nativeLayers } from './native-import.mjs';
import { launchHeadlessShell } from './browser.mjs';

const DPR = 3;
const HASH = /^[a-f0-9]{64}$/i;
const ID = /^[a-z0-9][a-z0-9_-]*$/i;
const MIME = {
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml',
  woff: 'font/woff', woff2: 'font/woff2', wasm: 'application/wasm',
};

function id(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`Invalid ${label}: ${value}`);
  return value;
}

export function options(spec, shot, theme) {
  const defaults = spec.capture ?? {};
  const local = shot.capture ?? {};
  const levels = [defaults, defaults.themes?.[theme], local, local.themes?.[theme]];
  const config = Object.create(null);
  for (const level of levels.filter(Boolean)) {
    for (const [key, value] of Object.entries(level)) {
      if (key === 'themes') continue;
      if (['source', 'stage', 'anchors', 'heroSharpRects', 'query'].includes(key)
        && value && typeof value === 'object') {
        const inherited = typeof config[key] === 'object' ? config[key] : {};
        config[key] = { ...inherited, ...value };
        if (key === 'source' && value.replacements) {
          config[key].replacements = { ...inherited.replacements, ...value.replacements };
        }
      } else {
        config[key] = value;
      }
    }
  }
  config.forbidden = spec.forbidden ?? [];
  config.emphasis = shot.emphasis;
  config.modalMotion = Boolean(shot.modal);
  return config;
}

async function pinnedFile(root, source) {
  const path = (source?.env && process.env[source.env]) || source?.path;
  if (!path || !HASH.test(source?.sha256)) throw new Error('Source requires a path (or environment value) and SHA-256 pin');
  const bytes = await readFile(resolve(root, path));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== source.sha256.toLowerCase()) throw new Error(`SHA-256 mismatch for ${path}: got ${sha256}`);
  return { bytes, sha256 };
}

export async function redactions(root, source) {
  const file = source?.redactions;
  const map = file ? JSON.parse((await pinnedFile(root, file)).bytes) : {};
  return { ...map, ...source?.replacements };
}

async function fixtureServer(root, source, forbidden) {
  const { bytes, sha256 } = await pinnedFile(root, source);
  const replacements = await redactions(root, source);
  function sanitize(input, mime) {
    const textual = /^(?:text\/|application\/json|image\/svg)/.test(mime);
    let data = textual ? new TextDecoder('utf-8', { fatal: true }).decode(input) : input;
    for (const [literal, replacement] of Object.entries(replacements)) {
      if (!literal || typeof replacement !== 'string') throw new Error('Invalid replacement');
      if (textual) data = data.replaceAll(literal, () => replacement);
    }
    for (const literal of [...Object.keys(replacements),...forbidden]) {
      if (textual ? data.toLowerCase().includes(literal.toLowerCase()) : data.includes(literal)) throw new Error('Unredacted value in capture fixture or asset');
    }
    return { bytes:data, mime };
  }
  const resources = new Map([['/', sanitize(bytes, 'text/html; charset=utf-8')]]);
  for (const [urlPath, asset] of Object.entries(source.assets ?? {})) {
    if (!/^\/(?:[\w-]+\/)*[\w.-]+$/.test(urlPath) || /\/\.{1,2}$/.test(urlPath)) {
      throw new Error(`Invalid asset URL path: ${urlPath}`);
    }
    const mime = MIME[urlPath.split('.').at(-1)];
    if (!mime) throw new Error(`Unsupported asset extension: ${urlPath}`);
    resources.set(urlPath, sanitize((await pinnedFile(root, asset)).bytes, mime));
  }
  const server = createServer((request, response) => {
    const pathname = request.url.split('?')[0];
    const resource = request.method === 'GET' && resources.get(pathname);
    if (!resource) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': resource.mime,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': [
        "default-src 'self' data: blob:", "script-src 'self' 'unsafe-inline' blob:",
        "style-src 'self' 'unsafe-inline'", "connect-src 'self'", "base-uri 'none'",
        "object-src 'none'", "frame-src 'none'", "form-action 'none'",
      ].join('; '),
    }).end(resource.bytes);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}`, sha256 };
}

function selector(ref) {
  const value = typeof ref === 'string' ? ref : ref?.selector;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Expected a nonempty locator selector');
  return value;
}

async function measure(page, ref, stage) {
  const target = selector(ref);
  const locator = page.locator(target);
  await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0 || box.x < 0 || box.y < 0
    || box.x + box.width > stage.width || box.y + box.height > stage.height) {
    throw new Error(`Locator must have a nonempty box within the stage: ${target}`);
  }
  return box;
}

function pixelClip({ x, y, width, height }) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  return { x: left, y: top, width: Math.ceil(x + width) - left, height: Math.ceil(y + height) - top };
}

function normalized({ x, y, width, height }, stage) {
  return { x: x / stage.width, y: y / stage.height, w: width / stage.width, h: height / stage.height };
}

async function textSweepRects(page, control, stage, plane) {
  const target = selector(control);
  const { controlBox, ink, padded } = await page.locator(target).evaluate(element => {
    const iconSelector = 'svg, img, [role="img"], [aria-hidden="true"]';
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const ranges = [];
    const fragments = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.data.trim();
      const parent = node.parentElement;
      if (!value || parent.closest(iconSelector)
        || !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const range = document.createRange();
      const start = node.data.length - node.data.trimStart().length;
      range.selectNodeContents(node);
      range.setStart(node, start);
      range.setEnd(node, start + value.length);
      const boxes = [...range.getClientRects()].filter(box => box.width > 0 && box.height > 0);
      if (!boxes.length) continue;
      fragments.push(...boxes);
      ranges.push(range.getBoundingClientRect());
    }
    if (!ranges.length) throw new Error('Text sweep requires visible text');
    if (Math.max(...fragments.map(box => box.top)) >= Math.min(...fragments.map(box => box.bottom))) {
      throw new Error('Text sweep requires a single line');
    }
    const x = Math.min(...ranges.map(box => box.left));
    const y = Math.min(...ranges.map(box => box.top));
    const right = Math.max(...ranges.map(box => box.right));
    const bottom = Math.max(...ranges.map(box => box.bottom));
    const pad = 1.5;
    // Nested spans often split a single caption for styling. Reject a
    // selector that strands adjacent words in the same label. Independent
    // buttons and icon text belong to separate targets.
    const interactive = 'a,button,label,[role="button"],[role="option"],[role="menuitem"]';
    const owner = element.closest(interactive);
    const container = owner ?? (getComputedStyle(element).display.startsWith('inline') && element.parentElement);
    if (container && container !== element) {
      const siblings = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let n = siblings.nextNode(); n; n = siblings.nextNode()) {
        const parent = n.parentElement;
        if (element.contains(n) || !n.data.trim() || parent.closest(iconSelector) ||
          parent.closest(interactive) !== owner ||
          !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          const overlap = Math.min(bottom,r.bottom)-Math.max(y,r.top);
          const distance = Math.max(r.left-right,x-r.right);
          if (r.width>0 && overlap>.5*Math.max(bottom-y,r.height) && distance>=-pad && distance<(bottom-y)*.62)
            throw new Error('Text sweep splits adjacent words. Select the complete label');
        }
      }
    }
    for (const icon of element.querySelectorAll(iconSelector)) {
      if (!icon.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const box = icon.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && box.right > x - pad && box.left < right + pad
        && box.bottom > y - pad && box.top < bottom + pad) {
        throw new Error('Text sweep box overlaps excluded content');
      }
    }
    if(element.closest('button,input,[role="button"],[role="switch"]'))
      throw new Error('Use pressure or lift for buttons and switches');
    return {
      controlBox: element.getBoundingClientRect().toJSON(),
      ink: { x, y, width: right - x, height: bottom - y },
      padded: { x: x - pad, y: y - pad, width: right - x + 2 * pad, height: bottom - y + 2 * pad },
    };
  });
  if (padded.x < 0 || padded.y < 0 || padded.x + padded.width > stage.width
    || padded.y + padded.height > stage.height) {
    throw new Error(`Text sweep must fit within the stage: ${target}`);
  }
  return {
    controlRect: { ...normalized(controlBox, stage), plane },
    textRect: { ...normalized(padded, stage), plane },
    textInkRect: { ...normalized(ink, stage), plane },
  };
}

async function focusRects(page, entries, stage, foreground, hasPanel) {
  const pairs = [];
  const subject = foreground && await page.locator(selector(foreground)).elementHandle();
  try {
    for (const [name, ref] of Object.entries(entries ?? {})) {
      const box = await measure(page, ref, stage);
      let plane = ref.plane === 'panel' ? 'elevated' : ref.plane;
      if (plane === undefined) {
        const inside = subject && await page.locator(selector(ref)).evaluate(
          (element, ancestor) => ancestor.contains(element), subject,
        );
        plane = inside ? 'elevated' : 'parent';
      }
      if (plane !== 'parent' && !(plane === 'elevated' && hasPanel)) {
        throw new Error(`Invalid plane for ${name}: ${plane}`);
      }
      pairs.push([name, { ...normalized(box, stage), plane }]);
    }
  } finally {
    await subject?.dispose();
  }
  return Object.fromEntries(pairs);
}

// Hide only the selected text runs. A CSS highlight leaves layout, icons,
// descendants and inherited currentColor paint in place.
async function withoutInk(page,ref,expose){
  const handle=await page.locator(selector(ref)).evaluateHandle(element=>{
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    const group=new Highlight();
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      if(!n.data.trim() || n.parentElement.closest('svg,img,[role="img"],[aria-hidden="true"]'))continue;
      const range=document.createRange();
      range.selectNodeContents(n);
      group.add(range);
    }
    const style=document.createElement('style');
    style.textContent='::highlight(macroframe-ink){color:transparent;text-shadow:none}';
    document.head.append(style);
    CSS.highlights.set('macroframe-ink',group);
    return style;
  });
  try {await expose()}
  finally {
    await handle.evaluate(style=>{CSS.highlights.delete('macroframe-ink');style.remove()});
    await handle.dispose();
  }
}

async function snap(page, out, file, stage, clip, omitBackground = false) {
  const dest = join(out, file);
  await mkdir(dirname(dest), { recursive: true });
  const png = await page.screenshot({ clip, omitBackground, scale: 'device' });
  const { width, height } = clip ?? stage;
  if (png.readUInt32BE(16) !== width * DPR || png.readUInt32BE(20) !== height * DPR) {
    throw new Error(`Unexpected PNG dimensions in ${file}, expected ${width * DPR}×${height * DPR}`);
  }
  await writeFile(dest, png, { flag: 'wx' });
}

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) throw new Error('Expected a finite nonnegative duration');
  return ms;
}

async function steps(page, list, stage, out) {
  for (const step of list ?? []) {
    const target = step.selector === undefined ? undefined : page.locator(selector(step.selector));
    switch (step.op) {
      case 'click': await target.click(); break;
      case 'press': await (target ?? page.keyboard).press(step.key); break;
      case 'hover': await target.hover(); break;
      case 'fill': await target.fill(step.value); break;
      case 'select': await target.selectOption(step.value); break;
      case 'wait':
        if (target) await target.waitFor({ state: step.state ?? 'visible' });
        if (step.ms !== undefined) await page.waitForTimeout(duration(step.ms));
        if (!target && step.ms === undefined) throw new Error('wait requires selector or ms');
        break;
      case 'css':
        if (typeof step.css !== 'string') throw new Error('css requires a CSS string');
        await page.addStyleTag({ content: step.css });
        break;
      case 'attribute':
        if (!/^(?:data-[\w-]+|aria-[\w-]+|class|role|dir|lang|hidden)$/.test(step.name)
          || (step.value !== null && typeof step.value !== 'string')) {
          throw new Error('attribute requires an allowed name and a string or null value');
        }
        await target.evaluate((element, { name, value }) => {
          if (value === null) element.removeAttribute(name);
          else element.setAttribute(name, value);
        }, { name: step.name, value: step.value });
        break;
      case 'screenshot':
        await snap(page, out, `actions/${id(step.name, 'screenshot name')}.png`, stage,
          target ? pixelClip(await measure(page, step.selector, stage)) : undefined);
        break;
      default: throw new Error(`Unknown step op: ${step.op}`);
    }
  }
}

async function withPaint(page, ref, mode, callback) {
  const marker = 'data-dom-capture-target';
  const target = page.locator(selector(ref));
  const previous = await target.getAttribute(marker);
  await target.evaluate((element, name) => element.setAttribute(name, ''), marker);
  const marked = `[${marker}]`;
  const css = mode === 'hide'
    ? `${marked}, ${marked} * { visibility: hidden !important; }`
    : `html, body { background: transparent !important; }
       body *:not(:is(${marked}, ${marked} *)) { visibility: hidden !important; }
       ${marked} { visibility: visible !important; }`;
  try {
    const style = await page.addStyleTag({ content: css });
    try {
      await callback();
    } finally {
      await style.evaluate(element => element.remove());
    }
  } finally {
    await target.evaluate((element, { marker, previous }) => {
      if (previous === null) element.removeAttribute(marker);
      else element.setAttribute(marker, previous);
    }, { marker, previous });
  }
}

async function actionFrames(page, actions, stage, out) {
  const result = [];
  const seen = new Set();
  for (const action of actions ?? []) {
    const name = id(action.id, 'action ID');
    if (seen.has(name)) throw new Error(`Duplicate action ID: ${name}`);
    seen.add(name);
    const intervalMs = duration(action.intervalMs ?? 48);
    if (!intervalMs || !Array.isArray(action.frames) || !action.frames.length
      || action.frames.some(frame => !Array.isArray(frame))) {
      throw new Error(`Action ${name} requires a positive interval and a nonempty list of step arrays`);
    }
    const clip = pixelClip(await measure(page, action.selector, stage));
    await steps(page, action.before, stage, out);
    const files = [];
    for (const [index, frame] of action.frames.entries()) {
      await steps(page, frame, stage, out);
      const file = `actions/${name}-${String(index).padStart(2, '0')}.png`;
      await snap(page, out, file, stage, clip);
      files.push(file);
    }
    result.push({ id: name, rect: normalized(clip, stage), intervalMs, files });
  }
  return result;
}

async function exposures(page, config, stage, out) {
  if (config.modalMotion && (!config.opening || !config.triggerRect || !config.modalRect)) {
    throw new Error('Modal capture requires opening steps, triggerRect, and modalRect');
  }
  const parentRect = async ref => ({ ...normalized(await measure(page, ref, stage), stage), plane: 'parent' });
  let triggerRect;
  await steps(page, config.setup, stage, out);
  if (config.opening) {
    await steps(page, config.opening, stage, out);
    await page.evaluate(() => document.fonts.ready);
    if (config.modalMotion) triggerRect = await parentRect(config.triggerRect);
    await snap(page, out, 'opening.png', stage);
  }
  await steps(page, config.before, stage, out);
  await page.evaluate(() => document.fonts.ready);
  const modalRect = config.modalMotion && await parentRect(config.modalRect);
  const modalRadiusPx = config.modalMotion ? config.modalRect.radius : undefined;
  if (modalRadiusPx !== undefined && (!Number.isFinite(modalRadiusPx) || modalRadiusPx < 0)) {
    throw new Error('Modal radius must be a nonnegative number');
  }
  const window = await measure(page, config.windowRect, stage);
  const denseForm = await page.locator(selector(config.windowRect)).evaluate(root =>
    [root,...root.querySelectorAll('form,[role="form"]')].some(form =>
      form.matches('form,[role="form"]') && [...form.querySelectorAll('input,select,textarea,[role="textbox"]')]
        .filter(el=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})).length>=3));
  const foreground = config.foreground;
  const panel = config.panelRect ?? foreground;
  const panelClip = panel && pixelClip(await measure(page, panel, stage));
  const bed = foreground ? config.bed ?? {} : false;
  const bedRef = config.bedRect ?? (bed && panel);
  const bedClip = bedRef && pixelClip(await measure(page, bedRef, stage));
  const radius = panel?.radius ?? 0;
  if (!Number.isFinite(radius) || radius < 0) throw new Error('Panel radius must be a nonnegative number');
  const opacity = foreground?.opacity ?? 1;
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('Foreground opacity must be between 0 and 1');
  const framed = config.framingCenterUV ?? [
    (window.x + window.width / 2) / stage.width,
    (window.y + window.height / 2) / stage.height,
  ];
  if (!Array.isArray(framed) || framed.length !== 2
    || framed.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw new Error('framingCenterUV must be a pair of normalized coordinates');
  }
  const alphaForeground = foreground?.alpha === true;
  const anchors = await focusRects(page, config.anchors, stage, foreground, !!panelClip);
  const heroSharpRects = await focusRects(page, config.heroSharpRects, stage, foreground, !!panelClip);
  let textRects;
  if (config.emphasis?.mode === 'text-sweep') {
    const { controlRect, ...measured } = await textSweepRects(
      page, config.heroSharpRects?.control, stage, heroSharpRects.control?.plane,
    );
    heroSharpRects.control = controlRect;
    textRects = measured;
  }
  let liveCanvas;
  if (config.liveCanvas) {
    const rect = normalized(await measure(page, config.liveCanvas, stage), stage);
    const size = await page.locator(selector(config.liveCanvas)).evaluate(node => {
      if (!(node instanceof HTMLCanvasElement) || !node.width || !node.height) {
        throw new Error('liveCanvas must select a canvas with a nonempty backing buffer');
      }
      return { width: node.width, height: node.height };
    });
    liveCanvas = { rect, ...size };
  }
  const meta = {
    ...(liveCanvas && { liveCanvas }),
    ...(config.opening && { opening: true }),
    ...(modalRect && { triggerRect, modalRect, ...(modalRadiusPx !== undefined && { modalRadiusPx }) }),
    ...(!foreground && config.after?.length && { flatCommit: true }),
    windowRect: normalized(window, stage),
    framingCenterUV: framed,
    ...(panelClip && { panelRect: normalized(panelClip, stage), panelRadiusPx: radius }),
    ...(bedRef && { bedRect: normalized(pixelClip(await measure(page, bedRef, stage)), stage) }),
    anchors,
    heroSharpRects,
    ...textRects,
    ...(config.semantics && { semantics: config.semantics }),
    ...(denseForm && { denseForm:true }),
    ...(foreground && { alphaForeground, foregroundOpacity: opacity }),
  };
  async function plate(name,clip,alpha){
    await snap(page,out,name,stage,clip,alpha);
    if(textRects && name===(textRects.textRect.plane==='parent'?'parent.png':'foreground.png')){
      await withoutInk(page,config.heroSharpRects.control,()=>snap(page,out,'no-ink.png',stage,clip,alpha));
    }
  }
  async function parent() {
    if (bed?.color === undefined) {
      await plate('parent.png');
      return;
    }
    const cover = await page.evaluateHandle(({ color, clip }) => {
      if (!clip || typeof color !== 'string' || !CSS.supports('color', color)) {
        throw new Error('bed.color requires a measured bed and a valid CSS color');
      }
      const element = document.createElement('div');
      Object.assign(element.style, {
        position: 'fixed',
        inset: 'auto',
        left: `${clip.x}px`, top: `${clip.y}px`,
        width: `${clip.width}px`, height: `${clip.height}px`,
        backgroundColor: color,
        pointerEvents: 'none',
        zIndex: '2147483647',
      });
      document.body.append(element);
      return element;
    }, { color: bed.color, clip: bedClip });
    try {
      await plate('parent.png');
    } finally {
      await cover.evaluate(element => element.remove());
      await cover.dispose();
    }
  }
  if (bed) {
    await steps(page, bed.steps, stage, out);
    if (bed.hide === false) await parent();
    else await withPaint(page, bed.hide ?? foreground, 'hide', parent);
  } else {
    await parent();
  }
  await steps(page, bed ? bed.restore : undefined, stage, out);

  async function subject(file) {
    const shot = () => plate(file, panelClip || undefined, alphaForeground);
    if (alphaForeground) await withPaint(page, foreground, 'isolate', shot);
    else await shot();
  }

  if (foreground) {
    await steps(page, foreground.steps, stage, out);
    await subject('foreground.png');
  }
  const actions = await actionFrames(page, config.actions, stage, out);
  if (actions.length) meta.actions = actions;
  await steps(page, config.after, stage, out);
  if (foreground) await subject('state-commit.png');
  else if (config.after?.length) await snap(page, out, 'state-commit.png', stage);
  return meta;
}

async function replaceLayers(root, shotId, theme, produce) {
  const parent = join(root, 'layers', shotId);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.capture-'));
  try {
    const generated = join(staging, 'next');
    await mkdir(generated);
    await produce(generated);
    const destination = join(parent, theme);
    const backup = join(staging, 'previous');
    let hadPrevious = true;
    try {
      await rename(destination, backup);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hadPrevious = false;
    }
    try {
      await rename(generated, destination);
    } catch (error) {
      if (hadPrevious) await rename(backup, destination);
      throw error;
    }
    if (hadPrevious) await rm(backup, { recursive: true });
  } finally {
    // Keep a recovery copy if restoring the old output failed.
    await rm(join(staging, 'next'), { recursive: true, force: true });
    await rmdir(staging).catch(error => {
      if (error.code !== 'ENOTEMPTY') throw error;
    });
  }
}

async function captureTheme(browser, root, sourceRoot, shotId, theme, config) {
  const { width, height } = config.stage ?? {};
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('stage requires positive integer width and height');
  }
  selector(config.windowRect);
  const stage = { width, height, dpr: DPR, foregroundDpr: DPR, depthMaskDpr: 1 };
  const { server, origin, sha256 } = await fixtureServer(sourceRoot, config.source, config.forbidden);
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: DPR,
      colorScheme: config.colorScheme ?? (theme === 'dark' || theme === 'light' ? theme : 'no-preference'),
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    try {
      await context.route('**/*', route => route.request().url().startsWith(`${origin}/`)
        ? route.continue()
        : route.abort());
      await context.routeWebSocket('**/*', socket => socket.close());
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: { async writeText() {}, async readText() { return ''; } },
        });
      });
      const page = await context.newPage();
      const timeout = duration(config.timeoutMs ?? 45000);
      if (!timeout) throw new Error('Expected a positive capture timeout');
      page.setDefaultTimeout(timeout);
      const query = new URLSearchParams(config.query);
      await page.goto(`${origin}/?${query}`, { waitUntil: 'load' });
      await replaceLayers(root, shotId, theme, async generated => {
        const meta = await exposures(page, config, stage, generated);
        await writeFile(join(generated, 'meta.json'), JSON.stringify({
          shotId, theme, stage, source: { standard: config.source.standard ?? 'dom-fixture', sha256 }, ...meta,
        }, null, 2) + '\n');
      });
    } finally {
      await context.close();
    }
  } finally {
    await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  }
}

/** Render selected declarative captures under an absolute spec directory. */
export async function capture({ spec, root, sourceRoot = root, shots, themes, chromium, executablePath,
  browserTools, cpuRaster = true }) {
  if (!isAbsolute(root)) throw new Error('root must be an absolute spec directory');
  const jobs = [];
  for (const shot of shots) {
    const shotId = id(shot.id, 'shot ID');
    if (shot.capture?.source === 'prebuilt') continue;
    for (const theme of themes) {
      id(theme, 'theme name');
      const config = options(spec, shot, theme);
      if (config.source !== 'prebuilt') jobs.push({ shotId, theme, config });
    }
  }
  if (!jobs.length) return;
  const fixtures = [];
  for (const job of jobs) {
    const { shotId, theme, config } = job;
    if (config.source?.standard !== 'native-crops') {
      fixtures.push(job);
      continue;
    }
    const files = nativeLayers(sourceRoot, config.source, shotId, theme);
    await replaceLayers(root, shotId, theme, async target => {
      for (const [path, bytes] of files) {
        await mkdir(dirname(join(target, path)), {recursive:true});
        await writeFile(join(target, path), bytes);
      }
    });
  }
  if (!fixtures.length) return;
  const tools = browserTools ? browserTools() : { chromium, executablePath };
  const browser = await launchHeadlessShell(tools.chromium, tools.executablePath, [
    // Subpixel coverage near clipped SVG strokes can change with the
    // scheduling of tile repaints. Keep this isolated to the DOM session.
    ...(cpuRaster ? ['--disable-gpu-rasterization', '--disable-partial-raster',
      '--disable-accelerated-2d-canvas', '--num-raster-threads=1'] : []),
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ]);
  try {
    for (const { shotId, theme, config } of fixtures) {
      try {
        await captureTheme(browser, root, sourceRoot, shotId, theme, config);
      } catch (cause) {
        throw new Error(`Capture ${shotId}/${theme}: ${cause.message}`, { cause });
      }
    }
  } finally {
    await browser.close();
  }
}
