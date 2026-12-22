import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CAMERA_PRESETS, SHOT_PRESETS } from './presets.mjs';

const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

const BASE_CSS = `
* { box-sizing: border-box; }
:root {
  color-scheme: light dark;
  --page-bg: oklab(14% -0.004 -0.012);
  --surface: oklab(21% -0.005 -0.014);
  --surface-raised: oklab(25% -0.005 -0.015);
  --bed: oklab(17% -0.004 -0.012);
  --border: oklab(34% -0.004 -0.010);
  --ink: oklab(94% -0.002 -0.006);
  --muted: oklab(70% -0.003 -0.008);
  --accent: oklab(62% -0.045 -0.155);
  --accent-active: oklab(58% -0.115 0.055);
  --accent-ink: oklab(98% 0 0);
  --badge-bg: oklab(27% -0.008 -0.022);
  --badge-active-bg: oklab(28% -0.048 0.028);
  --badge-active-ink: oklab(86% -0.075 0.045);
  --paper: oklab(18% 0 0);
  --paper-ink: oklab(94% 0 0);
}
@media (prefers-color-scheme: light) {
  :root {
    --page-bg: oklab(95% -0.002 -0.005);
    --surface: oklab(99% 0 0);
    --surface-raised: oklab(97% -0.002 -0.004);
    --bed: oklab(91% -0.003 -0.006);
    --border: oklab(83% -0.003 -0.007);
    --ink: oklab(21% -0.004 -0.010);
    --muted: oklab(46% -0.004 -0.008);
    --accent: oklab(50% -0.042 -0.165);
    --accent-active: oklab(49% -0.112 0.052);
    --accent-ink: oklab(98% 0 0);
    --badge-bg: oklab(92% -0.006 -0.014);
    --badge-active-bg: oklab(91% -0.038 0.022);
    --badge-active-ink: oklab(34% -0.088 0.044);
    --paper: oklab(96% 0 0);
    --paper-ink: oklab(22% 0 0);
  }
}
:root[data-appearance="light"] {
  color-scheme: light;
  --page-bg: oklab(95% -0.002 -0.005);
  --surface: oklab(99% 0 0);
  --surface-raised: oklab(97% -0.002 -0.004);
  --bed: oklab(91% -0.003 -0.006);
  --border: oklab(83% -0.003 -0.007);
  --ink: oklab(21% -0.004 -0.010);
  --muted: oklab(46% -0.004 -0.008);
  --accent: oklab(50% -0.042 -0.165);
  --accent-active: oklab(49% -0.112 0.052);
  --accent-ink: oklab(98% 0 0);
  --badge-bg: oklab(92% -0.006 -0.014);
  --badge-active-bg: oklab(91% -0.038 0.022);
  --badge-active-ink: oklab(34% -0.088 0.044);
  --paper: oklab(96% 0 0);
  --paper-ink: oklab(22% 0 0);
}
:root[data-appearance="dark"] {
  color-scheme: dark;
  --page-bg: oklab(14% -0.004 -0.012);
  --surface: oklab(21% -0.005 -0.014);
  --surface-raised: oklab(25% -0.005 -0.015);
  --bed: oklab(17% -0.004 -0.012);
  --border: oklab(34% -0.004 -0.010);
  --ink: oklab(94% -0.002 -0.006);
  --muted: oklab(70% -0.003 -0.008);
  --accent: oklab(62% -0.045 -0.155);
  --accent-active: oklab(58% -0.115 0.055);
  --accent-ink: oklab(98% 0 0);
  --badge-bg: oklab(27% -0.008 -0.022);
  --badge-active-bg: oklab(28% -0.048 0.028);
  --badge-active-ink: oklab(86% -0.075 0.045);
  --paper: oklab(18% 0 0);
  --paper-ink: oklab(94% 0 0);
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--page-bg);
  color: var(--ink);
  font-family: system-ui, -apple-system, sans-serif;
}
#stage {
  width: 1200px;
  height: 800px;
  background: var(--page-bg);
  display: grid;
  place-items: center;
  position: relative;
  overflow: hidden;
}
.card {
  width: 720px;
  padding: 40px;
  border-radius: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.eyebrow {
  margin: 0 0 8px;
  font-size: 13px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}
.heading {
  margin: 0 0 12px;
  font-size: 28px;
  line-height: 1.2;
  color: var(--ink);
}
.copy {
  margin: 0 0 28px;
  font-size: 16px;
  line-height: 1.5;
  color: var(--muted);
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
.badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 148px;
  height: 36px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--badge-bg);
  color: var(--muted);
  border: 1px solid var(--border);
}
.badge[data-state="active"] {
  background: var(--badge-active-bg);
  color: var(--badge-active-ink);
  border-color: var(--accent-active);
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 176px;
  height: 46px;
  border-radius: 10px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.btn[data-state="active"] {
  background: var(--accent-active);
  border-color: var(--accent-active);
}
`.trim();

const APPEARANCE_SCRIPT = `
const appearance = new URLSearchParams(location.search).get('appearance');
if (appearance === 'light' || appearance === 'dark') {
  document.documentElement.setAttribute('data-appearance', appearance);
}
document.documentElement.dataset.ready = 'true';
`.trim();

function buildFixtureHtml(preset) {
  let extraCss = '';
  let body = '';
  let script = '';

  if (preset === 'control-commit') {
    body = `
    <section id="settings-card" class="card">
      <p class="eyebrow">Workspace Preferences</p>
      <h1 class="heading">Deterministic Sync Engine</h1>
      <p class="copy">Commit changes locally to verify press state, badge transition, and optical focus lock.</p>
      <div class="row">
        <span id="status-badge" class="badge" data-state="idle">Pending</span>
        <button id="action-btn" class="btn" type="button" data-state="idle">Apply Changes</button>
      </div>
    </section>`;
    script = `
const btn = document.getElementById('action-btn');
const badge = document.getElementById('status-badge');
btn.addEventListener('click', () => {
  const active = btn.dataset.state !== 'active';
  btn.dataset.state = active ? 'active' : 'idle';
  btn.textContent = active ? 'Changes Applied' : 'Apply Changes';
  badge.dataset.state = active ? 'active' : 'idle';
  badge.textContent = active ? 'Verified' : 'Pending';
});`;
  } else if (preset === 'text-sheen') {
    extraCss = `
#editorial-card {
  width: 760px;
  padding: 0;
  overflow: hidden;
  border-radius: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.card-meta {
  padding: 28px 40px 20px;
}
#sheen-band {
  width: 100%;
  padding: 56px 40px;
  background: var(--paper);
  display: flex;
  align-items: center;
  justify-content: center;
}
#phrase {
  margin: 0;
  padding: 10px 18px;
  font-size: 44px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.02em;
  color: var(--paper-ink);
  white-space: nowrap;
}
.card-foot {
  padding: 20px 40px 28px;
  font-size: 14px;
  color: var(--muted);
}`;
    body = `
    <article id="editorial-card">
      <div class="card-meta">
        <p class="eyebrow">Optical Specimen</p>
      </div>
      <div id="sheen-band">
        <h1 id="phrase">Optical focus locked</h1>
      </div>
      <div class="card-foot">Registered luminance sweep across a single uniform surface band.</div>
    </article>`;
  } else if (preset === 'surface-lift') {
    extraCss = `
#card-bed {
  width: 560px;
  height: 300px;
  border-radius: 12px;
  background: var(--bed);
  position: relative;
}
#hero-card {
  position: absolute;
  inset: 0;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 36px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}`;
    body = `
    <div id="card-bed">
      <section id="hero-card">
        <div>
          <p class="eyebrow">Elevated Plane</p>
          <h1 class="heading">Surface Depth Layer</h1>
          <p class="copy">Opaque card rising smoothly from a uniform solid bed.</p>
        </div>
        <div class="row">
          <span id="status-badge" class="badge" data-state="idle">Seated</span>
          <button id="action-btn" class="btn" type="button" data-state="idle">Inspect Layer</button>
        </div>
      </section>
    </div>`;
    script = `
const btn = document.getElementById('action-btn');
const badge = document.getElementById('status-badge');
btn.addEventListener('click', () => {
  const active = btn.dataset.state !== 'active';
  btn.dataset.state = active ? 'active' : 'idle';
  badge.dataset.state = active ? 'active' : 'idle';
  badge.textContent = active ? 'Active' : 'Seated';
});`;
  } else if (preset === 'popover-bloom') {
    extraCss = `
#workspace {
  width: 760px;
  height: 440px;
  padding: 40px;
  border-radius: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
#popover-menu {
  position: absolute;
  top: 126px;
  right: 40px;
  width: 280px;
  padding: 12px;
  border-radius: 12px;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
#popover-menu[hidden] {
  display: none;
}
.menu-opt {
  width: 100%;
  height: 42px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.menu-opt[data-selected="true"] {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}`;
    body = `
    <section id="workspace">
      <div class="row">
        <div>
          <p class="eyebrow">Command Menu</p>
          <h1 class="heading">Output Profile</h1>
        </div>
        <button id="trigger-btn" class="btn" type="button">Choose Profile</button>
      </div>
      <div id="popover-menu" hidden>
        <button id="opt-one" class="menu-opt" type="button" data-selected="false">Balanced Master</button>
        <button id="opt-two" class="menu-opt" type="button" data-selected="false">Compact Web</button>
      </div>
      <div class="row">
        <span class="copy" style="margin:0">Current active preset</span>
        <span id="status-badge" class="badge" data-state="idle">Standard</span>
      </div>
    </section>`;
    script = `
const trigger = document.getElementById('trigger-btn');
const menu = document.getElementById('popover-menu');
const optOne = document.getElementById('opt-one');
const badge = document.getElementById('status-badge');
trigger.addEventListener('click', () => {
  menu.hidden = false;
});
optOne.addEventListener('click', () => {
  optOne.dataset.selected = 'true';
  badge.dataset.state = 'active';
  badge.textContent = 'Balanced';
  menu.hidden = true;
});`;
  } else if (preset === 'live-surface') {
    extraCss = `
#instrument-panel {
  width: 720px;
  padding: 36px;
  border-radius: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 24px;
}
#scope {
  width: 520px;
  height: 220px;
  display: block;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bed);
}`;
    body = `
    <section id="instrument-panel">
      <div>
        <p class="eyebrow">Live Instrument</p>
        <h1 class="heading">Waveform Telemetry</h1>
      </div>
      <canvas id="scope" width="520" height="220"></canvas>
      <div class="row">
        <span id="status-badge" class="badge" data-state="idle">Idle</span>
        <button id="action-btn" class="btn" type="button" data-state="idle">Lock Signal</button>
      </div>
    </section>`;
    script = `
const scope = document.getElementById('scope');
const ctx = scope.getContext('2d');
ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bed').trim();
ctx.fillRect(0, 0, scope.width, scope.height);
const btn = document.getElementById('action-btn');
const badge = document.getElementById('status-badge');
btn.addEventListener('click', () => {
  const active = btn.dataset.state !== 'active';
  btn.dataset.state = active ? 'active' : 'idle';
  badge.dataset.state = active ? 'active' : 'idle';
  badge.textContent = active ? 'Locked' : 'Idle';
});`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Macroframe Fixture — ${preset}</title>
<style>
${BASE_CSS}
${extraCss ? '\n' + extraCss.trim() : ''}
</style>
</head>
<body>
  <main id="stage">${body}
  </main>
<script>
${APPEARANCE_SCRIPT}
${script ? '\n' + script.trim() : ''}
</script>
</body>
</html>
`;
}

function buildLiveCanvasJs() {
  return `export function createLiveCanvas(surface, { theme } = {}) {
  const ctx = surface.getContext('2d');
  const dark = theme !== 'light';
  const bg = dark ? 'oklab(17% -0.004 -0.012)' : 'oklab(91% -0.003 -0.006)';
  const grid = dark ? 'oklab(29% -0.004 -0.010)' : 'oklab(81% -0.003 -0.007)';
  const wave = dark ? 'oklab(68% -0.055 -0.145)' : 'oklab(48% -0.052 -0.155)';
  const dot = dark ? 'oklab(84% -0.075 0.045)' : 'oklab(46% -0.095 0.048)';

  return {
    render(pose = {}) {
      const w = surface.width;
      const h = surface.height;
      const phase = (pose.phase ?? 0) * Math.PI * 2;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (h * i) / 4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      ctx.strokeStyle = wave;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 4) {
        const u = x / w;
        const env = Math.sin(u * Math.PI);
        const y = h / 2 - Math.sin(u * Math.PI * 6 + phase) * (h * 0.32 * env);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      const px = w * (0.2 + 0.6 * (0.5 - 0.5 * Math.cos(phase)));
      const pu = px / w;
      const py = h / 2 - Math.sin(pu * Math.PI * 6 + phase) * (h * 0.32 * Math.sin(pu * Math.PI));
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
    },
  };
}
`;
}

function buildShotCapture(preset) {
  if (preset === 'control-commit') {
    return {
      heroSharpRects: { control: '#action-btn' },
      anchors: { establish: '#settings-card', control: '#action-btn' },
      after: [{ op: 'click', selector: '#action-btn' }],
    };
  }
  if (preset === 'text-sheen') {
    return {
      heroSharpRects: { control: '#phrase' },
      anchors: { establish: '#editorial-card', control: '#phrase' },
    };
  }
  if (preset === 'surface-lift') {
    return {
      panelRect: { selector: '#hero-card', radius: 12 },
      foreground: { selector: '#hero-card' },
      bedRect: '#card-bed',
      heroSharpRects: { control: { selector: '#action-btn', plane: 'elevated' } },
      anchors: { establish: '#card-bed', control: { selector: '#action-btn', plane: 'elevated' } },
      after: [{ op: 'click', selector: '#action-btn' }],
    };
  }
  if (preset === 'popover-bloom') {
    return {
      opening: [{ op: 'wait', selector: '#trigger-btn' }],
      before: [{ op: 'click', selector: '#trigger-btn' }, { op: 'wait', selector: '#popover-menu' }],
      triggerRect: '#trigger-btn',
      modalRect: '#popover-menu',
      heroSharpRects: { control: '#opt-one' },
      anchors: { establish: '#workspace', control: '#opt-one' },
      actions: [
        {
          id: 'select',
          selector: '#stage',
          frames: [[{ op: 'attribute', selector: '#opt-one', name: 'data-selected', value: 'true' }]],
        },
        {
          id: 'commit',
          selector: '#stage',
          frames: [[{ op: 'click', selector: '#opt-one' }]],
        },
      ],
    };
  }
  if (preset === 'live-surface') {
    return {
      liveCanvas: '#scope',
      heroSharpRects: { control: '#action-btn' },
      anchors: { establish: '#instrument-panel', control: '#action-btn' },
      after: [{ op: 'click', selector: '#action-btn' }],
    };
  }
  return {
    heroSharpRects: { control: '#action-btn' },
  };
}

export function initProject({
  preset = 'control-commit',
  camera,
  out = '.',
  source,
  fixture = false,
  force = false,
} = {}) {
  if (!Object.hasOwn(SHOT_PRESETS, preset)) {
    throw new Error(`Unknown shot preset "${preset}". Expected one of: ${Object.keys(SHOT_PRESETS).join(', ')}`);
  }
  if (camera !== undefined && !Object.hasOwn(CAMERA_PRESETS, camera)) {
    throw new Error(`Unknown camera preset "${camera}". Expected one of: ${Object.keys(CAMERA_PRESETS).join(', ')}`);
  }

  const dir = resolve(out);
  const specPath = join(dir, 'macroframe.spec.json');
  if (existsSync(specPath) && !force) {
    throw new Error(`Refusing to overwrite existing ${specPath}. Pass --force to replace it.`);
  }

  mkdirSync(dir, { recursive: true });

  let sourceConfig = null;
  let fixturePath = null;
  let sha256 = null;

  if (fixture) {
    fixturePath = join(dir, 'fixture.html');
    const html = buildFixtureHtml(preset);
    writeFileSync(fixturePath, html);
    sha256 = sha256Hex(Buffer.from(html));
    sourceConfig = { path: 'fixture.html', sha256 };
    if (preset === 'live-surface') {
      const canvasPath = join(dir, 'live-canvas.js');
      const js = buildLiveCanvasJs();
      writeFileSync(canvasPath, js);
    }
  } else if (source) {
    const absSource = resolve(dir, source);
    const bytes = readFileSync(absSource);
    sha256 = sha256Hex(bytes);
    sourceConfig = { path: source, sha256 };
  }

  const shot = {
    id: 'hero',
    title: preset.replace(/(^|-)([a-z])/g, (_, sep, ch) => (sep ? ' ' : '') + ch.toUpperCase()),
    preset,
    ...(camera ? { cameraPreset: camera } : {}),
    ...(preset === 'live-surface' && fixture ? { canvasModule: './live-canvas.js' } : {}),
    ...(preset === 'popover-bloom'
      ? {
          sequences: {
            select: { alpha: [48, 103] },
            commit: { alpha: [103, 126] },
          },
        }
      : {}),
    capture: buildShotCapture(preset),
  };

  const spec = {
    title: 'Macroframe Study',
    version: 'v1',
    themes: ['dark', 'light'],
    lightTheme: 'light',
    strictFocus: true,
    capture: {
      ...(sourceConfig ? { source: sourceConfig } : {}),
      stage: { width: 1200, height: 800 },
      windowRect: '#stage',
      themes: {
        dark: { query: { appearance: 'dark' }, colorScheme: 'dark' },
        light: { query: { appearance: 'light' }, colorScheme: 'light' },
      },
    },
    shots: [shot],
  };

  writeFileSync(specPath, JSON.stringify(spec, null, 2) + '\n');

  console.log(
    `Initialized Macroframe project (${preset}) at ${specPath}\n` +
    `Next steps:\n` +
    `  1. macroframe capture --spec macroframe.spec.json\n` +
    `  2. macroframe fit --spec macroframe.spec.json --write\n` +
    `  3. macroframe build --spec macroframe.spec.json\n` +
    `  4. macroframe evidence --spec macroframe.spec.json --posters\n` +
    `  5. macroframe verify --spec macroframe.spec.json`
  );

  return { specPath, fixturePath, sha256 };
}
