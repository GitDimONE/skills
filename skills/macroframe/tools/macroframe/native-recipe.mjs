import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {pngDimensions} from './validate.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bundlePattern = /^[\w-]+(?:\.[\w-]+)+$/;
const keyPattern = /^[a-zA-Z0-9][\w-]*$/;
const pathSegmentPattern = /^[\w-][\w.-]*$/;

function sanitizeKey(filename, used) {
  let base = basename(filename, '.png')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/-+$/, '');
  if (!base || !keyPattern.test(base)) base = 'frame';
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n++}`;
  }
  used.add(candidate);
  return candidate;
}

function isRect(value) {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isSafeInteger);
}

function isSize(value) {
  return Array.isArray(value) && value.length === 2 && value.every(v => Number.isSafeInteger(v) && v > 0);
}

export function scaffoldNativeRecipe(options = {}) {
  const {dir: rawDir, out: rawOut, appearance = 'dark', dpr = 2, windowSize, rect: explicitRect} = options;
  assert(typeof rawDir === 'string' && rawDir.length > 0, 'Specify a capture directory (dir)');
  assert(typeof rawOut === 'string' && rawOut.length > 0, 'Specify an output recipe path (out)');
  assert(['light', 'dark'].includes(appearance), 'Invalid appearance: expected light or dark');
  assert([1, 2, 3, 4].includes(dpr), 'Invalid dpr: expected 1, 2, 3, or 4');

  const dir = resolve(rawDir);
  const out = resolve(rawOut);
  const outDir = dirname(out);

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw Error(`Capture directory does not exist: ${dir}`);
  }

  const pngFiles = readdirSync(dir)
    .filter(name => name.endsWith('.png') && statSync(join(dir, name)).isFile())
    .sort();
  if (!pngFiles.length) {
    throw Error(`No .png files found in ${dir}`);
  }

  let receipt = null;
  const receiptBySha = new Map();
  const receiptPath = join(dir, 'review-receipt.json');
  if (existsSync(receiptPath)) {
    receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (Array.isArray(receipt?.samples)) {
      for (const sample of receipt.samples) {
        if (!Array.isArray(sample?.crops)) continue;
        for (const crop of sample.crops) {
          if (typeof crop?.sha256 === 'string' && !receiptBySha.has(crop.sha256)) {
            receiptBySha.set(crop.sha256, {
              rect: crop.rect,
              sample: sample.index,
              deliveryMs: sample.deliveryMs,
            });
          }
        }
      }
    }
  }

  const bundleIdentifier = options.bundle ?? receipt?.bundleIdentifier ?? 'org.example.App';
  assert(
    typeof bundleIdentifier === 'string' && bundlePattern.test(bundleIdentifier),
    `Invalid bundle identifier: ${bundleIdentifier}`
  );

  const inspected = [];
  let width = null;
  let height = null;
  for (const filename of pngFiles) {
    const absPath = join(dir, filename);
    const bytes = readFileSync(absPath);
    const dims = pngDimensions(bytes);
    if (!dims || dims.width <= 0 || dims.height <= 0) {
      throw Error(`Invalid PNG file: ${filename}`);
    }
    if (width === null) {
      width = dims.width;
      height = dims.height;
    } else if (dims.width !== width || dims.height !== height) {
      throw Error(
        `PNG dimensions mismatch in ${filename}: expected ${width}x${height}, got ${dims.width}x${dims.height}`
      );
    }
    const rel = relative(outDir, absPath).split(sep).join('/');
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw Error(
        `PNG ${filename} is outside recipe directory ${outDir}. Place --out inside ${dir} so relative paths stay valid.`
      );
    }
    if (!rel.split('/').every(segment => pathSegmentPattern.test(segment))) {
      throw Error(`Unsupported path segment in relative PNG path: ${rel}`);
    }
    const sha256 = digest(bytes);
    inspected.push({filename, rel, sha256, receiptInfo: receiptBySha.get(sha256) ?? null});
  }

  if (2 * width !== 3 * height) {
    throw Error(
      `Expected a 3:2 PNG aspect ratio (2 * width === 3 * height), got ${width}x${height}`
    );
  }
  if (width % dpr !== 0 || height % dpr !== 0) {
    throw Error(
      `PNG dimensions ${width}x${height} must be evenly divisible by dpr ${dpr}`
    );
  }
  if (width * height > 33554432) {
    throw Error(`PNG dimensions ${width}x${height} exceed the 33,554,432 pixel limit`);
  }

  const windowPixelDimensions = windowSize ?? receipt?.windowPixelDimensions ?? [width, height];
  assert(
    isSize(windowPixelDimensions),
    `Invalid windowPixelDimensions: expected [W, H] positive integers, got ${JSON.stringify(windowPixelDimensions)}`
  );

  const usedKeys = new Set();
  const hasBefore = pngFiles.includes('before.png');
  const hasAfter = pngFiles.includes('after.png');
  const keysByFile = new Map();
  let parent = null;
  let commit = null;

  if (hasBefore && hasAfter) {
    usedKeys.add('before');
    usedKeys.add('after');
    keysByFile.set('before.png', 'before');
    keysByFile.set('after.png', 'after');
    parent = 'before';
    commit = 'after';
  }
  for (const filename of pngFiles) {
    if (!keysByFile.has(filename)) {
      keysByFile.set(filename, sanitizeKey(filename, usedKeys));
    }
  }
  if (!parent) {
    parent = keysByFile.get(pngFiles[0]);
    if (pngFiles.length >= 2) {
      commit = keysByFile.get(pngFiles[1]);
    }
  }

  const frames = {};
  let sharedRect = null;
  for (const {filename, rel, sha256, receiptInfo} of inspected) {
    const id = keysByFile.get(filename);
    const frameRect = explicitRect ?? receiptInfo?.rect ?? [0, 0, width, height];
    assert(
      isRect(frameRect) &&
        frameRect[0] >= 0 &&
        frameRect[1] >= 0 &&
        frameRect[2] === width &&
        frameRect[3] === height &&
        frameRect[0] + frameRect[2] <= windowPixelDimensions[0] &&
        frameRect[1] + frameRect[3] <= windowPixelDimensions[1],
      `Invalid frame rect for ${filename}: ${JSON.stringify(frameRect)} inside window ${JSON.stringify(windowPixelDimensions)}`
    );
    if (sharedRect === null) {
      sharedRect = frameRect;
    } else {
      assert.deepEqual(
        frameRect,
        sharedRect,
        `Frame rect mismatch in ${filename}: expected ${JSON.stringify(sharedRect)}, got ${JSON.stringify(frameRect)}`
      );
    }
    const entry = {path: rel, sha256, rect: frameRect};
    if (receiptInfo) {
      if (Number.isSafeInteger(receiptInfo.sample) && receiptInfo.sample >= 0) {
        entry.sample = receiptInfo.sample;
      }
      if (Number.isFinite(receiptInfo.deliveryMs) && receiptInfo.deliveryMs >= 0) {
        entry.deliveryMs = receiptInfo.deliveryMs;
      }
    }
    frames[id] = entry;
  }

  const heroSharpRects = {
    control: [
      Math.round(width * 0.38),
      Math.round(height * 0.42),
      Math.round(width * 0.24),
      Math.round(height * 0.16),
    ],
  };
  const anchors = {
    establish: [
      Math.round(width * 0.25),
      Math.round(height * 0.25),
      Math.round(width * 0.5),
      Math.round(height * 0.5),
    ],
  };

  const recipe = {
    schemaVersion: 1,
    bundleIdentifier,
    appearance,
    dpr,
    windowPixelDimensions,
    parent,
    ...(commit ? {commit} : {}),
    frames,
    heroSharpRects,
    anchors,
  };

  mkdirSync(outDir, {recursive: true});
  const body = JSON.stringify(recipe, null, 2) + '\n';
  writeFileSync(out, body);
  const sha256 = digest(Buffer.from(body));

  const specSnippet = {
    source: {
      standard: 'native-crops',
      path: basename(out),
      sha256,
    },
  };
  console.log(
    JSON.stringify(
      {
        out,
        sha256,
        parent,
        ...(commit ? {commit} : {}),
        spec: specSnippet,
      },
      null,
      2
    )
  );
  return {out, sha256, recipe};
}
