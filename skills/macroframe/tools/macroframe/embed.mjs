import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths } from './project.mjs';
import { validatePaint, validatePaintLiterals } from './validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const contractFile = 'macroframe-contract.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const escapeHtml = s => String(s)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');
const safeJson = value => JSON.stringify(value).replaceAll('<', '\\u003c');

const SHADOW_STYLE = `
:host {
  display: block;
  aspect-ratio: 16 / 9;
  position: relative;
  overflow: hidden;
  background: var(--mf-bg, oklab(14% 0 0));
  border-radius: inherit;
}
:host([interactive="replay"]) {
  cursor: pointer;
}
canvas {
  width: 100%;
  height: 100%;
  display: block;
}
img.poster {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  opacity: 1;
}
img.poster[data-hidden="true"] {
  display: none;
}
img.poster[data-faded="true"] {
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  img.poster {
    transition: opacity .28s ease-out;
  }
}
`.trim();

function buildEmbedScript() {
  return `const DEFAULT_BASE = new URL('./', import.meta.url).href;
const SHADOW_CSS = ${JSON.stringify(SHADOW_STYLE)};

function normalizeBase(raw) {
  if (!raw) return DEFAULT_BASE;
  const resolved = new URL(raw, document.baseURI).href;
  return resolved.endsWith('/') ? resolved : resolved + '/';
}

function findThemeHost(node) {
  let cur = node;
  while (cur) {
    if (cur.nodeType === 1 && cur.hasAttribute('data-theme')) return cur;
    cur = cur.parentNode || cur.host || null;
  }
  return null;
}

class MacroframeGlance extends HTMLElement {
  static get observedAttributes() {
    return ['shot', 'theme', 'poster', 'interactive', 'autoplay', 'base'];
  }

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = SHADOW_CSS;
    this._canvas = document.createElement('canvas');
    this._canvas.setAttribute('part', 'canvas');
    this._poster = document.createElement('img');
    this._poster.className = 'poster';
    this._poster.setAttribute('part', 'poster');
    this._poster.alt = '';
    this._poster.dataset.hidden = 'true';
    this._root.append(style, this._canvas, this._poster);

    this._motion = matchMedia('(prefers-reduced-motion: reduce)');
    this._colorScheme = matchMedia('(prefers-color-scheme: dark)');
    this._stage = null;
    this._engine = null;
    this._spec = null;
    this._shots = null;
    this._ready = false;
    this._readyPromise = null;
    this._destroyed = false;
    this._inView = false;
    this._ioSeen = false;
    this._userPaused = false;
    this._posterFailed = false;
    this._posterFallbackUsed = false;
    this._activeBase = null;
    this._io = null;
    this._themeObserver = null;
    this._themeHost = null;

    this._onPosterError = () => {
      if (!this.hasAttribute('poster') && !this._posterFallbackUsed && this._spec) {
        const isDefault = this._currentShot() === this._spec.shots[0].id &&
          this._resolveTheme() === this._spec.themes[0];
        if (isDefault) {
          this._posterFallbackUsed = true;
          this._poster.src = new URL('poster.png', this._activeBase || this._baseUrl()).href;
          return;
        }
      }
      this._posterFailed = true;
      this._poster.dataset.hidden = 'true';
    };

    this._onPosterLoad = () => {
      this._posterFailed = false;
      delete this._poster.dataset.hidden;
      if (this._ready && !this._motion.matches) {
        this._poster.dataset.faded = 'true';
      } else {
        delete this._poster.dataset.faded;
      }
    };

    this._onMotionChange = () => {
      if (this._destroyed || !this._stage) return;
      if (this._motion.matches) {
        this._stage.setReducedMotion(true);
        if (!this._posterFailed && this._poster.getAttribute('src')) {
          delete this._poster.dataset.hidden;
          delete this._poster.dataset.faded;
        }
      } else {
        this._stage.setReducedMotion(false);
        if (this._ready) this._poster.dataset.faded = 'true';
        this._syncPlayback();
      }
    };

    this._onSchemeChange = () => {
      if (this._destroyed || this.getAttribute('theme') !== 'auto') return;
      this._applyTheme();
    };

    this._onThemeAttrMutation = () => {
      if (this._destroyed || this.getAttribute('theme') !== 'auto') return;
      this._applyTheme();
    };

    this._onClick = () => {
      if (this.getAttribute('interactive') === 'replay') this.replay();
    };

    this._onKeyDown = event => {
      if (this.getAttribute('interactive') !== 'replay') return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.replay();
      }
    };
  }

  get ready() {
    return this._readyPromise || Promise.resolve();
  }

  get stage() {
    return this._stage;
  }

  connectedCallback() {
    this._destroyed = false;
    this._poster.addEventListener('error', this._onPosterError);
    this._poster.addEventListener('load', this._onPosterLoad);
    this._motion.addEventListener('change', this._onMotionChange);
    this._colorScheme.addEventListener('change', this._onSchemeChange);
    this.addEventListener('click', this._onClick);
    this.addEventListener('keydown', this._onKeyDown);
    this._syncInteractive();
    this._setupIntersectionObserver();
    this._syncThemeObserver();
    this._readyPromise = this._boot();
  }

  disconnectedCallback() {
    this._destroyed = true;
    this._ready = false;
    this._poster.removeEventListener('error', this._onPosterError);
    this._poster.removeEventListener('load', this._onPosterLoad);
    this._motion.removeEventListener('change', this._onMotionChange);
    this._colorScheme.removeEventListener('change', this._onSchemeChange);
    this.removeEventListener('click', this._onClick);
    this.removeEventListener('keydown', this._onKeyDown);
    if (this._io) {
      this._io.disconnect();
      this._io = null;
    }
    if (this._themeObserver) {
      this._themeObserver.disconnect();
      this._themeObserver = null;
    }
    this._themeHost = null;
    if (this._stage) {
      this._stage.destroy();
      this._stage = null;
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal || !this.isConnected) return;
    if (name === 'interactive') {
      this._syncInteractive();
      return;
    }
    if (name === 'autoplay') {
      this._syncPlayback();
      return;
    }
    if (name === 'poster') {
      this._updatePoster(true);
      return;
    }
    if (name === 'base') {
      const nextBase = this._baseUrl();
      if (this._activeBase && nextBase !== this._activeBase) {
        if (this._stage) {
          this._stage.destroy();
          this._stage = null;
        }
        this._ready = false;
        this._readyPromise = this._boot();
      }
      return;
    }
    if (name === 'theme') {
      this._syncThemeObserver();
      this._applyTheme();
      return;
    }
    if (name === 'shot') {
      this._applyShot();
    }
  }

  play() {
    this._userPaused = false;
    if (!this._stage || this._motion.matches) return;
    this._stage.play();
  }

  pause() {
    this._userPaused = true;
    if (!this._stage) return;
    this._stage.pause();
  }

  replay() {
    if (!this._stage || this._motion.matches) return;
    this._userPaused = false;
    this._stage.setFrame(0);
    this._stage.play();
  }

  _baseUrl() {
    return normalizeBase(this.getAttribute('base'));
  }

  _autoplayAllowed() {
    return this.getAttribute('autoplay') !== 'false';
  }

  _currentShot() {
    const raw = this.getAttribute('shot');
    if (this._shots && raw && Object.hasOwn(this._shots, raw)) return raw;
    return this._spec ? this._spec.shots[0].id : null;
  }

  _resolveTheme() {
    if (!this._spec) return null;
    const themes = this._spec.themes;
    const light = this._spec.lightTheme;
    const darkDefault = themes.find(t => t !== light) || themes[0];
    const lightDefault = light && themes.includes(light) ? light : themes[0];
    const raw = this.getAttribute('theme');
    if (raw && raw !== 'auto' && themes.includes(raw)) return raw;
    if (raw === 'auto') {
      const host = findThemeHost(this.parentNode || this.getRootNode()?.host || null);
      if (host) {
        const value = host.getAttribute('data-theme');
        if (value && themes.includes(value)) return value;
        if (value === 'light') return lightDefault;
        if (value === 'dark') return darkDefault;
      }
      return this._colorScheme.matches ? darkDefault : lightDefault;
    }
    return themes[0];
  }

  _syncInteractive() {
    if (this.getAttribute('interactive') === 'replay') {
      if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');
      this.setAttribute('role', 'button');
      if (!this.hasAttribute('aria-label')) {
        const shot = this._shots && this._currentShot() ? this._shots[this._currentShot()] : null;
        this.setAttribute('aria-label', shot?.title ? 'Replay ' + shot.title : 'Replay animation');
      }
    } else if (this.getAttribute('role') === 'button') {
      this.removeAttribute('role');
      this.removeAttribute('tabindex');
    }
  }

  _setupIntersectionObserver() {
    if (this._io) this._io.disconnect();
    this._ioSeen = false;
    this._io = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      this._ioSeen = true;
      this._inView = entry.isIntersecting && entry.intersectionRatio >= 0.15;
      this._syncPlayback();
    }, { threshold: 0.15 });
    this._io.observe(this);
  }

  _checkInitialVisibility() {
    if (this._ioSeen) return;
    const rect = this.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const area = rect.width * rect.height;
    if (area <= 0) {
      this._inView = false;
      return;
    }
    const overlapX = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const overlapY = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    this._inView = (overlapX * overlapY) / area >= 0.15;
  }

  _syncThemeObserver() {
    if (this._themeObserver) {
      this._themeObserver.disconnect();
      this._themeObserver = null;
    }
    this._themeHost = null;
    if (this.getAttribute('theme') !== 'auto') return;
    const target = findThemeHost(this.parentNode || this.getRootNode()?.host || null) || document.documentElement;
    if (!target) return;
    this._themeHost = target;
    this._themeObserver = new MutationObserver(this._onThemeAttrMutation);
    this._themeObserver.observe(target, { attributes: true, attributeFilter: ['data-theme'] });
  }

  _syncPlayback() {
    if (!this._stage || !this._ready || this._destroyed) return;
    const shouldPlay = !this._motion.matches &&
      this._autoplayAllowed() &&
      !this._userPaused &&
      this._inView;
    if (shouldPlay) this._stage.play();
    else this._stage.pause();
  }

  _posterUrl() {
    const override = this.getAttribute('poster');
    if (override) return new URL(override, document.baseURI).href;
    const shot = this._currentShot();
    const theme = this._resolveTheme();
    if (!shot || !theme) return null;
    return new URL('layers/' + shot + '/' + theme + '/poster-settled.png', this._activeBase || this._baseUrl()).href;
  }

  _updatePoster(force = false) {
    if (!force && this._poster.dataset.faded === 'true' && !this._motion.matches) return;
    const url = this._posterUrl();
    if (!url) {
      this._poster.dataset.hidden = 'true';
      return;
    }
    if (this._poster.getAttribute('src') === url) return;
    this._posterFallbackUsed = false;
    this._posterFailed = false;
    delete this._poster.dataset.faded;
    this._poster.src = url;
  }

  _applyTheme() {
    if (!this._stage || !this._spec) return;
    const theme = this._resolveTheme();
    if (!theme) return;
    this._updatePoster(false);
    const current = this._stage.getTelemetry().theme;
    if (current === theme) return;
    this._stage.setTheme(theme).then(() => {
      if (!this._destroyed) this._syncPlayback();
    }).catch(() => {});
  }

  _applyShot() {
    if (!this._stage || !this._shots) return;
    const shot = this._currentShot();
    if (!shot) return;
    this._updatePoster(false);
    const current = this._stage.getTelemetry().shotId;
    if (current === shot) return;
    this._stage.setShot(shot).then(() => {
      if (!this._destroyed) this._syncPlayback();
    }).catch(() => {});
  }

  async _boot() {
    const base = this._baseUrl();
    this._activeBase = base;
    const contractUrl = new URL('macroframe-contract.json', base).href;
    const engineUrl = new URL('macroframe-engine.js', base).href;

    const [specResp, engine] = await Promise.all([
      fetch(contractUrl),
      import(engineUrl),
    ]);
    if (!specResp.ok) {
      throw new Error('Failed to load macroframe contract: ' + specResp.status);
    }
    const spec = await specResp.json();
    if (this._destroyed || base !== this._activeBase) return;

    this._spec = spec;
    this._engine = engine;
    this._shots = engine.configure(spec);

    const shotId = this._currentShot();
    const theme = this._resolveTheme();
    this._updatePoster(true);

    const assetMap = { 'macroframe-contract.json': contractUrl };
    for (const rel of Object.keys(spec.assets || {})) {
      assetMap[rel] = new URL(rel, base).href;
    }

    const stage = engine.createMacroframeStage(this._canvas, {
      assetMap,
      shotId,
      theme,
      autoplay: false,
      reducedMotion: this._motion.matches,
      onFrame: telemetry => {
        if (!telemetry.ready || this._destroyed) return;
        if (!this._motion.matches) {
          this._poster.dataset.faded = 'true';
        }
      },
    });
    this._stage = stage;

    await stage.ready;
    if (this._destroyed || this._stage !== stage) {
      stage.destroy();
      return;
    }
    this._ready = true;
    this._syncInteractive();
    this._checkInitialVisibility();
    if (this._motion.matches) {
      stage.setReducedMotion(true);
    } else {
      this._poster.dataset.faded = 'true';
      this._syncPlayback();
    }
  }
}

if (!customElements.get('macroframe-glance')) {
  customElements.define('macroframe-glance', MacroframeGlance);
}
`;
}

export function embed({ project, root, out }) {
  assert(project && root && out, 'embed requires { project, root, out }');
  assert(!existsSync(out), 'Provide --out NEW_DIR for a fresh embed bundle');

  const index = readFileSync(join(root, 'index.html'), 'utf8');
  const { digest, ...release } = project;
  assert.equal(
    hash(index + JSON.stringify(release, null, 2) + '\n'),
    digest,
    'Stale index.html — run build and verify again'
  );

  const bundlePaths = paths(project);
  const verifiedFiles = [];
  for (const name of bundlePaths) {
    const src = join(root, name);
    const bytes = readFileSync(src);
    if (name === contractFile) {
      assert.equal(
        bytes.toString('utf8'),
        JSON.stringify(project, null, 2) + '\n',
        'Stale release contract — run build and verify again'
      );
    } else {
      assert.equal(
        hash(bytes),
        project.assets[name],
        'Stale release asset ' + name + ' — run build and verify again'
      );
    }
    verifiedFiles.push({ name, src });
  }

  const embedJs = buildEmbedScript();
  validatePaint(SHADOW_STYLE);
  validatePaintLiterals(embedJs);

  const template = readFileSync(join(here, 'embed.html'), 'utf8');
  const templateValues = {
    title: escapeHtml(project.title),
    base: './',
    defaultShot: escapeHtml(project.shots[0].id),
    defaultTheme: escapeHtml(project.themes[0]),
    allowedShots: safeJson(project.shots.map(s => s.id)),
    allowedThemes: safeJson(project.themes),
  };
  const embedHtml = template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert(Object.hasOwn(templateValues, key), 'Unknown embed.html placeholder: ' + key);
    return templateValues[key];
  });
  const styleMatch = embedHtml.match(/<style>([\s\S]+?)<\/style>/);
  assert(styleMatch, 'Missing <style> block in embed.html');
  validatePaint(styleMatch[1]);
  validatePaintLiterals(embedHtml);

  mkdirSync(out, { recursive: true });
  const files = [];

  for (const { name, src } of verifiedFiles) {
    const dest = join(out, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    files.push(name);
  }

  const rootPoster = join(root, 'poster.png');
  if (existsSync(rootPoster)) {
    copyFileSync(rootPoster, join(out, 'poster.png'));
    files.push('poster.png');
  }
  for (const shot of project.shots) {
    for (const theme of project.themes) {
      const rel = join('layers', shot.id, theme, 'poster-settled.png').replaceAll('\\', '/');
      const src = join(root, rel);
      if (existsSync(src)) {
        const dest = join(out, rel);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        files.push(rel);
      }
    }
  }

  writeFileSync(join(out, 'macroframe-embed.js'), embedJs);
  files.push('macroframe-embed.js');

  writeFileSync(join(out, 'embed.html'), embedHtml);
  files.push('embed.html');

  const defaultShot = project.shots[0].id;
  const defaultTheme = project.themes[0];
  console.log(
    `Embedded ${project.title} (${project.version}) -> ${out}\n` +
    `Drop-in web component:\n` +
    `  <script type="module" src="./macroframe-embed.js"></script>\n` +
    `  <macroframe-glance shot="${defaultShot}" theme="${defaultTheme}"></macroframe-glance>\n` +
    `Drop-in iframe:\n` +
    `  <iframe src="./embed.html?shot=${defaultShot}&theme=${defaultTheme}" style="width:100%;aspect-ratio:16/9;border:0"></iframe>`
  );

  return { out, files, digest: project.digest };
}
