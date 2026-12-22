import { existsSync, readdirSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const SHELL_SUBPATHS = [
  'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  'chrome-headless-shell-mac-x64/chrome-headless-shell',
  'chrome-headless-shell-linux/chrome-headless-shell',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-linux/headless_shell',
];

function loadPlaywright({ cwd, sourceRoot }) {
  const envVal = process.env.MACROFRAME_PLAYWRIGHT;
  if (envVal) {
    return createRequire(import.meta.url)(resolve(envVal));
  }
  const attempts = [];
  const cwdPath = resolve(cwd);
  attempts.push(() => createRequire(join(cwdPath, 'package.json'))('playwright'));
  if (sourceRoot && resolve(sourceRoot) !== cwdPath) {
    attempts.push(() => createRequire(join(resolve(sourceRoot), 'package.json'))('playwright'));
  }
  attempts.push(() => createRequire(import.meta.url)('playwright'));
  for (const attempt of attempts) {
    try {
      return attempt();
    } catch {
      // Try next resolution location.
    }
  }
  throw new Error(
    'Playwright not found. Install it in your project with:\n' +
    '  npm install --no-save playwright && npx playwright install chromium --only-shell\n' +
    '(Or set MACROFRAME_PLAYWRIGHT to an installed playwright module.)'
  );
}

function findHeadlessShell(chromium) {
  const envVal = process.env.MACROFRAME_SHELL;
  if (envVal) return envVal;
  const cacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH || null,
    join(homedir(), 'Library/Caches/ms-playwright'),
    process.env.XDG_CACHE_HOME ? join(process.env.XDG_CACHE_HOME, 'ms-playwright') : null,
    join(homedir(), '.cache/ms-playwright'),
  ].filter(Boolean);
  for (const dir of cacheDirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir)
        .filter(name => name.startsWith('chromium_headless_shell-'))
        .sort()
        .reverse();
    } catch {
      continue;
    }
    for (const entry of entries) {
      for (const subpath of SHELL_SUBPATHS) {
        const candidate = join(dir, entry, subpath);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  const fallback = chromium?.executablePath?.();
  if (fallback && /^chrome-headless-shell(?:\.exe)?$/.test(basename(fallback)) && existsSync(fallback)) {
    return fallback;
  }
  throw new Error(
    'chrome-headless-shell not found. Install it with:\n' +
    '  npx playwright install chromium --only-shell\n' +
    '(Or set MACROFRAME_SHELL to the executable path.)'
  );
}

export function resolveBrowserTools({ cwd = process.cwd(), sourceRoot } = {}) {
  const { chromium } = loadPlaywright({ cwd, sourceRoot });
  const executablePath = findHeadlessShell(chromium);
  return { chromium, executablePath };
}

export async function launchHeadlessShell(chromium, executablePath, extraArgs = []) {
  if (!executablePath) throw new Error('Set MACROFRAME_SHELL to chrome-headless-shell');
  const shell = await realpath(executablePath);
  if (!/^chrome-headless-shell(?:\.exe)?$/.test(basename(shell))) {
    throw new Error('Macroframe requires a chrome-headless-shell executable');
  }
  return chromium.launch({
    headless: true,
    executablePath: shell,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--window-size=1440,930',
      '--run-all-compositor-stages-before-draw',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-background-networking',
      ...extraArgs,
    ],
  });
}
