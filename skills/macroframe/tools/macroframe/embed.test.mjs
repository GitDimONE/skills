import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { build } from './project.mjs';
import { render } from './render.mjs';
import { embed } from './embed.mjs';
import { launchHeadlessShell } from './browser.mjs';
import { validatePaint, validatePaintLiterals } from './validate.mjs';

function resolvePlaywright() {
  const candidates = [];
  if (process.env.MACROFRAME_PLAYWRIGHT) {
    candidates.push(() => createRequire(import.meta.url)(resolve(process.env.MACROFRAME_PLAYWRIGHT)));
  }
  candidates.push(() => createRequire(join(process.cwd(), 'package.json'))('playwright'));
  candidates.push(() => createRequire(import.meta.url)('playwright'));
  for (const load of candidates) {
    try {
      const mod = load();
      if (mod?.chromium) return mod;
    } catch {}
  }
  return null;
}

function findShellInDir(baseDir) {
  if (!baseDir || !existsSync(baseDir)) return null;
  let entries = [];
  try {
    entries = readdirSync(baseDir).sort().reverse();
  } catch {
    return null;
  }
  const relCandidates = [
    join('chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
    join('chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
    join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
    join('chrome-mac', 'headless_shell'),
    join('chrome-linux', 'headless_shell'),
    'chrome-headless-shell',
  ];
  for (const entry of entries) {
    if (!entry.startsWith('chromium_headless_shell-') && !entry.startsWith('chromium-')) continue;
    for (const rel of relCandidates) {
      const candidate = join(baseDir, entry, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveShell() {
  if (process.env.MACROFRAME_SHELL && existsSync(process.env.MACROFRAME_SHELL)) {
    return process.env.MACROFRAME_SHELL;
  }
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
  ];
  for (const root of roots) {
    const found = findShellInDir(root);
    if (found) return found;
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function startServer(rootDir, extraRoutes = {}) {
  return new Promise(resolveServer => {
    const server = createServer((req, res) => {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (Object.hasOwn(extraRoutes, pathname)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(extraRoutes[pathname]);
        return;
      }
      const clean = pathname.replace(/^\/+/, '');
      const file = join(rootDir, clean);
      if (!file.startsWith(rootDir) || !existsSync(file)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const pw = resolvePlaywright();
const executablePath = resolveShell();

test('embed bundle, custom element, IO pause/resume, reduced motion, and iframe postMessage', {
  skip: !pw || !executablePath,
  timeout: 180_000,
}, async () => {
  const { chromium } = pw;
  const workDir = mkdtempSync(join(tmpdir(), 'mf-embed-'));
  const siteDir = join(workDir, 'site');
  const evidenceDir = join(workDir, 'evidence');
  const embedDir = join(workDir, 'embed');

  const themes = ['dark', 'light'];
  const spec = {
    title: 'Embed Fixture',
    version: 'v1',
    themes,
    lightTheme: 'light',
    shots: [
      {
        id: 'hero',
        title: 'Hero Drift',
        persistentPlate: true,
        move: { name: 'Push', beats: [0, 76, 104, 143], travel: [0.02, 0.01, 0.35] },
      },
    ],
  };

  let browser;
  let server;
  try {
    browser = await launchHeadlessShell(chromium, executablePath);
    const fixturePage = await browser.newPage();
    const makePng = async (width, height, seed) => Buffer.from(await fixturePage.evaluate(({ width, height, seed }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(width, height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          pixels.data.set([
            (x * 7 + seed) % 256,
            (y * 11 + seed * 2) % 256,
            ((x + y) * 5 + seed * 3) % 256,
            255,
          ], i);
        }
      }
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL().split(',')[1];
    }, { width, height, seed }), 'base64');

    for (const [i, theme] of themes.entries()) {
      const dir = join(siteDir, 'layers', 'hero', theme);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'parent.png'), await makePng(160, 90, 24 + i * 96));
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({
        shotId: 'hero',
        theme,
        stage: { width: 160, height: 90, dpr: 1 },
        windowRect: { x: 0, y: 0, w: 1, h: 1 },
        depthMask: false,
      }));
    }
    await fixturePage.close();

    const project = await build(siteDir, spec, true);
    await render({
      project,
      root: siteDir,
      shots: spec.shots,
      themes: spec.themes,
      out: evidenceDir,
      command: 'evidence',
      chromium,
      executablePath,
      dpr: 1,
      posters: true,
    });

    const result = embed({ project, root: siteDir, out: embedDir });
    assert.equal(result.out, embedDir);
    assert.equal(result.digest, project.digest);

    for (const required of [
      'embed.html',
      'macroframe-embed.js',
      'macroframe-contract.json',
      'macroframe-engine.js',
      'poster.png',
      'layers/hero/dark/poster-settled.png',
      'layers/hero/light/poster-settled.png',
    ]) {
      assert(existsSync(join(embedDir, required)), 'Missing ' + required);
      assert(result.files.includes(required), 'Unlisted ' + required);
    }

    const embedHtml = readFileSync(join(embedDir, 'embed.html'), 'utf8');
    const embedJs = readFileSync(join(embedDir, 'macroframe-embed.js'), 'utf8');
    const htmlStyle = embedHtml.match(/<style>([\s\S]+?)<\/style>/);
    assert(htmlStyle);
    validatePaint(htmlStyle[1]);
    validatePaintLiterals(embedHtml);
    validatePaintLiterals(embedJs);

    assert.throws(
      () => embed({ project, root: siteDir, out: embedDir }),
      /NEW_DIR/
    );

    const landingHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Landing</title>
  <style>
    html, body { margin: 0; padding: 0; background: oklab(18% 0 0); }
    .spacer { height: 2400px; }
    .slot { width: 640px; }
  </style>
</head>
<body>
  <div class="slot">
    <macroframe-glance id="g" shot="hero" theme="dark"></macroframe-glance>
  </div>
  <div class="spacer"></div>
  <script type="module" src="/macroframe-embed.js"></script>
</body>
</html>`;

    const iframeHostHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Iframe Host</title>
  <style>
    html, body { margin: 0; padding: 0; background: oklab(18% 0 0); }
    iframe { width: 640px; height: 360px; border: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="f" src="/embed.html?shot=hero&theme=dark"></iframe>
</body>
</html>`;

    const srv = await startServer(embedDir, {
      '/landing.html': landingHtml,
      '/iframe-host.html': iframeHostHtml,
    });
    server = srv.server;
    const baseUrl = srv.url;

    const errors = [];
    const attachErrorListeners = page => {
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('requestfailed', req => errors.push('requestfailed: ' + req.url()));
      page.on('response', r => { if (r.status() >= 400) errors.push('http ' + r.status() + ': ' + r.url()); });
    };

    // Checks 1, 2, 3: blank landing page, live theme switch, IO pause/resume
    const page = await browser.newPage({ viewport: { width: 960, height: 720 }, reducedMotion: 'no-preference' });
    attachErrorListeners(page);
    await page.goto(baseUrl + '/landing.html');
    await page.waitForFunction(() => {
      const el = document.getElementById('g');
      return el && el.stage && el.stage.getTelemetry().ready;
    });

    const initial = await page.evaluate(() => {
      const el = document.getElementById('g');
      const rect = el.getBoundingClientRect();
      const canvas = el.shadowRoot.querySelector('canvas');
      const gl = canvas.getContext('webgl2');
      const px = new Uint8Array(4);
      gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t = el.stage.getTelemetry();
      return {
        ratio: rect.width / rect.height,
        glError: gl.getError(),
        pixelSum: px[0] + px[1] + px[2] + px[3],
        theme: t.theme,
        playing: t.playing,
        chromeCount: el.shadowRoot.querySelectorAll('header, button, input, select, pre').length,
      };
    });
    assert(Math.abs(initial.ratio - 16 / 9) < 0.02, 'Expected 16:9 ratio, got ' + initial.ratio);
    assert.equal(initial.glError, 0);
    assert(initial.pixelSum > 0, 'Expected drawn WebGL pixels');
    assert.equal(initial.theme, 'dark');
    assert.equal(initial.playing, true);
    assert.equal(initial.chromeCount, 0);

    // Theme switch
    await page.evaluate(async () => {
      const el = document.getElementById('g');
      el.setAttribute('theme', 'light');
      await new Promise(r => setTimeout(r, 50));
    });
    await page.waitForFunction(() => {
      const el = document.getElementById('g');
      return el.stage.getTelemetry().theme === 'light' && el.stage.getTelemetry().ready;
    });

    // Scroll off-screen -> pause via IntersectionObserver
    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForFunction(() => document.getElementById('g').stage.getTelemetry().playing === false);

    // Scroll back into view -> resume via IntersectionObserver
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.getElementById('g').stage.getTelemetry().playing === true);
    await page.close();

    // Check 4: reduced motion holds settled frame 96 with playing === false
    const reducedPage = await browser.newPage({ viewport: { width: 960, height: 720 }, reducedMotion: 'reduce' });
    attachErrorListeners(reducedPage);
    await reducedPage.goto(baseUrl + '/landing.html');
    await reducedPage.waitForFunction(() => {
      const el = document.getElementById('g');
      return el && el.stage && el.stage.getTelemetry().ready;
    });
    const reducedState = await reducedPage.evaluate(() => {
      const t = document.getElementById('g').stage.getTelemetry();
      return { frame: t.frame, playing: t.playing, reducedMotion: t.reducedMotion };
    });
    assert.equal(reducedState.frame, 96);
    assert.equal(reducedState.playing, false);
    assert.equal(reducedState.reducedMotion, true);
    await reducedPage.close();

    // Check 5: iframe + postMessage theme switch
    const hostPage = await browser.newPage({ viewport: { width: 960, height: 720 }, reducedMotion: 'no-preference' });
    attachErrorListeners(hostPage);
    await hostPage.goto(baseUrl + '/iframe-host.html');
    const frameHandle = await hostPage.waitForSelector('#f');
    const frame = await frameHandle.contentFrame();
    await frame.waitForFunction(() => {
      const el = document.getElementById('glance');
      return el && el.stage && el.stage.getTelemetry().ready;
    });
    const beforeTheme = await frame.evaluate(() => document.getElementById('glance').stage.getTelemetry().theme);
    assert.equal(beforeTheme, 'dark');

    await hostPage.evaluate(() => {
      document.getElementById('f').contentWindow.postMessage({ type: 'macroframe:theme', theme: 'light' }, '*');
    });
    await frame.waitForFunction(() => {
      const el = document.getElementById('glance');
      return el.stage.getTelemetry().theme === 'light' && el.stage.getTelemetry().ready;
    });
    await hostPage.close();

    // Check 6: zero errors across all pages
    assert.deepEqual(errors, []);
  } finally {
    if (server) await new Promise(r => server.close(r));
    if (browser) await browser.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
