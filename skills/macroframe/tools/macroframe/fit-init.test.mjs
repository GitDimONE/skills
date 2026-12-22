import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveBrowserTools } from './browser.mjs';

const cli = fileURLToPath(new URL('./bin/macroframe.mjs', import.meta.url));

function findPlaywrightNodeModules() {
  const candidates = [];
  if (process.env.MACROFRAME_PLAYWRIGHT) {
    candidates.push(resolve(process.env.MACROFRAME_PLAYWRIGHT));
  }
  const req = createRequire(import.meta.url);
  for (const base of [process.cwd(), dirname(cli)]) {
    try {
      candidates.push(req.resolve('playwright', { paths: [base] }));
    } catch {
      // Not present here.
    }
  }
  let cur = process.cwd();
  while (true) {
    const nm = join(cur, 'node_modules');
    if (existsSync(join(nm, 'playwright'))) return nm;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const entry of candidates) {
    let dir = dirname(entry);
    while (true) {
      if (dir.endsWith('/node_modules') || dir.endsWith('\\node_modules')) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

let browserAvailable = false;
try {
  resolveBrowserTools();
  browserAvailable = true;
} catch {
  browserAvailable = false;
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.MACROFRAME_PLAYWRIGHT;
  delete env.MACROFRAME_SHELL;
  return env;
}

function prepareProjectDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const nm = findPlaywrightNodeModules();
  if (nm) {
    symlinkSync(nm, join(dir, 'node_modules'), 'dir');
  }
  return dir;
}

function runCli(cwd, args, timeout = 180_000) {
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: cleanEnv(),
    encoding: 'utf8',
    timeout,
  });
  assert.ifError(res.error);
  assert.equal(res.status, 0, `Command failed: macroframe ${args.join(' ')}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  return res;
}

test('control-commit zero-config pipeline: init -> capture -> fit -> build -> evidence -> verify -> embed', {
  skip: !browserAvailable,
  timeout: 300_000,
}, () => {
  const dir = prepareProjectDir('macroframe-fit-init-cc-');
  try {
    runCli(dir, ['init', '--preset', 'control-commit', '--fixture']);
    runCli(dir, ['capture', '--spec', 'macroframe.spec.json']);
    runCli(dir, ['fit', '--spec', 'macroframe.spec.json', '--write']);
    const fitted = JSON.parse(readFileSync(join(dir, 'macroframe.spec.json'), 'utf8'));
    assert.equal(fitted.shots[0].preset, 'control-commit');
    assert(Array.isArray(fitted.shots[0].framingCenterUV) && fitted.shots[0].framingCenterUV.length === 2);
    assert(Number.isFinite(fitted.shots[0].zoom));
    assert(Array.isArray(fitted.shots[0].pointer?.from) && Array.isArray(fitted.shots[0].pointer?.to));

    runCli(dir, ['build', '--spec', 'macroframe.spec.json']);
    runCli(dir, ['evidence', '--spec', 'macroframe.spec.json', '--posters']);
    runCli(dir, ['verify', '--spec', 'macroframe.spec.json']);
    runCli(dir, ['embed', '--spec', 'macroframe.spec.json', '--out', 'dist-embed']);

    const evDir = join(dir, '.smoke-tmp', 'v1', 'evidence');
    assert(existsSync(join(evDir, 'proof-pointer-hero-dark.png')), 'Missing proof-pointer-hero-dark.png');
    assert(existsSync(join(evDir, 'proof-pointer-hero-light.png')), 'Missing proof-pointer-hero-light.png');
    assert(existsSync(join(dir, 'dist-embed', 'macroframe-embed.js')), 'Missing dist-embed/macroframe-embed.js');
    assert(existsSync(join(dir, 'dist-embed', 'embed.html')), 'Missing dist-embed/embed.html');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('text-sheen zero-config pipeline: init -> capture -> fit -> build -> verify', {
  skip: !browserAvailable,
  timeout: 300_000,
}, () => {
  const dir = prepareProjectDir('macroframe-fit-init-ts-');
  try {
    runCli(dir, ['init', '--preset', 'text-sheen', '--fixture']);
    runCli(dir, ['capture', '--spec', 'macroframe.spec.json']);
    runCli(dir, ['fit', '--spec', 'macroframe.spec.json', '--write']);
    const fitted = JSON.parse(readFileSync(join(dir, 'macroframe.spec.json'), 'utf8'));
    assert.equal(fitted.shots[0].preset, 'text-sheen');
    assert(Array.isArray(fitted.shots[0].framingCenterUV) && fitted.shots[0].framingCenterUV.length === 2);
    assert(Number.isFinite(fitted.shots[0].zoom));

    runCli(dir, ['build', '--spec', 'macroframe.spec.json']);
    runCli(dir, ['verify', '--spec', 'macroframe.spec.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
