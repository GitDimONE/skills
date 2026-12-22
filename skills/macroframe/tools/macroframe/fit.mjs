import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as engine from './engine.mjs';
import { framing } from './framing.mjs';

const KEY_FRAMES = [0, 18, 36, 56, 76, 96, 114, 128, 143];
const VIEWPORT_W = 1440;
const VIEWPORT_H = 810;

const round = (value, decimals) => {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
};

const clamp01 = v => Math.max(0, Math.min(1, v));
const rectCenter = r => [r.x + r.w / 2, r.y + r.h / 2];

function clipCoverage(poly) {
  for (const axis of [0, 1]) {
    for (const edge of [0, 1]) {
      const next = [];
      for (const [i, p] of poly.entries()) {
        const q = poly[(i + 1) % poly.length];
        const inside = v => (edge ? v[axis] <= 1 : v[axis] >= 0);
        if (inside(p)) next.push(p);
        if (inside(p) !== inside(q)) {
          const t = (edge - p[axis]) / (q[axis] - p[axis]);
          next.push(p.map((x, k) => x + t * (q[k] - x)));
        }
      }
      poly = next;
    }
  }
  return Math.abs(poly.reduce((s, [x, y], i) => {
    const q = poly[(i + 1) % poly.length];
    return s + x * q[1] - y * q[0];
  }, 0)) / 2;
}

function quadBounds(q) {
  const xs = q.map(p => p[0]);
  const ys = q.map(p => p[1]);
  return [[Math.min(...xs), Math.max(...xs)], [Math.min(...ys), Math.max(...ys)]];
}

function resolveFocalRect(cfg, meta) {
  const dense = meta.denseForm || cfg.subject === 'dense-form' || meta.semantics?.subject === 'dense-form';
  const phrase = cfg.emphasis?.mode === 'text-sweep';
  if (dense && meta.anchors?.activeRegion) return { target: meta.anchors.activeRegion, dense: true, phrase };
  if (phrase && meta.textRect) return { target: meta.textRect, dense: false, phrase: true };
  if (meta.anchors?.activeRegion) return { target: meta.anchors.activeRegion, dense: false, phrase };
  if (meta.heroSharpRects?.control) return { target: meta.heroSharpRects.control, dense: false, phrase };
  if (meta.panelRect) return { target: meta.panelRect, dense: false, phrase };
  return { target: meta.windowRect, dense: false, phrase };
}

function evalFramingFast(cfg, metas) {
  let minCoverage = 1;
  let maxMargin = 0;
  let minScale = 1;
  let maxScale = 0;
  let targetDistSum = 0;
  let targetSamples = 0;
  let edgeMaxCoC = 0;
  let sharpnessPass = true;
  let allInBounds = true;

  for (const meta of metas) {
    const { target, dense, phrase } = resolveFocalRect(cfg, meta);
    for (const f of KEY_FRAMES) {
      const win = engine.projectRectUV(cfg, meta, f, meta.windowRect);
      const fill = clipCoverage(win);
      const [[wl, wr], [wt, wb]] = quadBounds(win);
      const margin = Math.max(wl, 1 - wr, wt, 1 - wb);
      if (fill < 0.65 || margin > 0.16) return null;
      minCoverage = Math.min(minCoverage, fill);
      maxMargin = Math.max(maxMargin, margin);

      if (target) {
        if (phrase && dense && meta.textRect) {
          const [[pl, pr], [pt, pb]] = quadBounds(engine.projectRectUV(cfg, meta, f, meta.textRect));
          const pSpan = pr - pl;
          if (pSpan < 0.28 || pSpan > 0.92 || pl < 0 || pr > 1 || pt < 0 || pb > 1) return null;
        }
        const q = engine.projectRectUV(cfg, meta, f, target);
        const [[l, r], [t, b]] = quadBounds(q);
        const scale = dense ? b - t : phrase ? r - l : Math.max(r - l, b - t);
        const [minS, maxS] = dense ? [0.4, 0.8] : phrase ? [0.28, 0.92] : [0.12, 0.94];
        if (scale < minS || scale > maxS) return null;
        if (dense || phrase || meta.anchors?.activeRegion) {
          if (l < 0 || r > 1 || t < 0 || b > 1) return null;
        } else if (clipCoverage(q) <= 0) {
          return null;
        }
        minScale = Math.min(minScale, scale);
        maxScale = Math.max(maxScale, scale);
        targetDistSum += Math.hypot((l + r) / 2 - 0.5, (t + b) / 2 - 0.5);
        targetSamples++;
      }
    }

    const focus = engine.auditShotSharpness(cfg, meta, 96);
    if (!focus.allInBounds) allInBounds = false;
    if (!focus.sharpnessPass) sharpnessPass = false;
    edgeMaxCoC = Math.max(edgeMaxCoC, focus.edgeMaxCoC ?? 0);
    for (const fc of cfg.focusChecks ?? []) {
      const check = engine.auditShotSharpness(cfg, meta, fc.frame);
      if (!check.allInBounds) allInBounds = false;
      if (!check.sharpnessPass) sharpnessPass = false;
    }
  }

  if (!allInBounds) return null;
  const meanDist = targetSamples ? targetDistSum / targetSamples : 0;
  return { minCoverage, maxMargin, minScale, maxScale, meanDist, sharpnessPass, edgeMaxCoC };
}

function scoreFraming(metrics, zoom) {
  let score = 0;
  if (metrics.sharpnessPass) score += 100;
  score -= metrics.maxMargin * 40;
  score += metrics.minCoverage * 12;
  score -= metrics.meanDist * 18;
  if (metrics.edgeMaxCoC >= 0.4) score += 8;
  else score -= (0.4 - metrics.edgeMaxCoC) * 20;
  // Prefer aesthetic sweet spot around 1.55–2.1
  if (zoom < 1.55) score -= (1.55 - zoom) * 4;
  else if (zoom > 2.1) score -= (zoom - 2.1) * 5;
  return score;
}

function verifyFramingFull(cfg, metas) {
  let minCoverage = 1;
  let maxMargin = 0;
  let minScale = 1;
  let maxScale = 0;
  let sharpnessPass = true;
  let allInBounds = true;
  let edgeMaxCoC = 0;
  let lastFocus = null;

  for (const meta of metas) {
    const summary = framing(cfg, meta, engine);
    minCoverage = Math.min(minCoverage, summary.minCoverage);
    maxMargin = Math.max(maxMargin, summary.maxMargin);
    if (summary.minScale != null) minScale = Math.min(minScale, summary.minScale);
    if (summary.maxScale != null) maxScale = Math.max(maxScale, summary.maxScale);
    const focus = engine.auditShotSharpness(cfg, meta, 96);
    lastFocus = focus;
    if (!focus.allInBounds) allInBounds = false;
    if (!focus.sharpnessPass) sharpnessPass = false;
    edgeMaxCoC = Math.max(edgeMaxCoC, focus.edgeMaxCoC ?? 0);
    for (const fc of cfg.focusChecks ?? []) {
      const check = engine.auditShotSharpness(cfg, meta, fc.frame);
      if (!check.allInBounds) allInBounds = false;
      if (!check.sharpnessPass) sharpnessPass = false;
    }
  }
  return {
    minCoverage,
    maxMargin,
    minScale,
    maxScale,
    sharpnessPass,
    allInBounds,
    edgeMaxCoC,
    focus: lastFocus,
  };
}

function solveFraming(baseCfg, metas) {
  const refMeta = metas[0];
  const { target } = resolveFocalRect(baseCfg, refMeta);
  const [wx, wy] = rectCenter(refMeta.windowRect);
  const [tx, ty] = target ? rectCenter(target) : [wx, wy];

  const seen = new Set();
  const candidates = [];

  const test = (cx, cy, zoom) => {
    const rcx = round(clamp01(cx), 4);
    const rcy = round(clamp01(cy), 4);
    const rz = round(Math.max(1.05, Math.min(3.0, zoom)), 3);
    const key = `${rcx},${rcy},${rz}`;
    if (seen.has(key)) return;
    seen.add(key);
    const candCfg = { ...baseCfg, framingCenterUV: [rcx, rcy], zoom: rz };
    const metrics = evalFramingFast(candCfg, metas);
    if (!metrics) return;
    candidates.push({
      framingCenterUV: [rcx, rcy],
      zoom: rz,
      metrics,
      score: scoreFraming(metrics, rz),
    });
  };

  // Coarse sweep: blend alpha from window center to target center, zoom 1.05..3.0 step 0.1
  for (let i = 0; i <= 10; i++) {
    const alpha = i / 10;
    const cx = wx + (tx - wx) * alpha;
    const cy = wy + (ty - wy) * alpha;
    for (let z = 1.05; z <= 3.001; z += 0.1) {
      test(cx, cy, z);
    }
  }

  // Fallback coarse 2D grid around midpoint if blend sweep missed
  if (!candidates.length) {
    const mx = (wx + tx) / 2;
    const my = (wy + ty) / 2;
    for (let dx = -0.16; dx <= 0.161; dx += 0.04) {
      for (let dy = -0.16; dy <= 0.161; dy += 0.04) {
        for (let z = 1.05; z <= 3.001; z += 0.1) {
          test(mx + dx, my + dy, z);
        }
      }
    }
  }

  if (!candidates.length) {
    throw new Error(
      `No valid framing found for shot "${baseCfg.id}". ` +
      `Window coverage (>= 0.65), max margin (<= 0.16), active scale, or focus bounds could not be satisfied simultaneously.`
    );
  }

  candidates.sort((a, b) => b.score - a.score);
  const bestCoarse = candidates[0];

  // Medium neighborhood around best coarse (step 0.04 center, 0.05 zoom)
  for (let dx = -0.08; dx <= 0.081; dx += 0.04) {
    for (let dy = -0.08; dy <= 0.081; dy += 0.04) {
      for (let dz = -0.15; dz <= 0.151; dz += 0.05) {
        test(bestCoarse.framingCenterUV[0] + dx, bestCoarse.framingCenterUV[1] + dy, bestCoarse.zoom + dz);
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const bestMed = candidates[0];

  // Fine neighborhood (step 0.015 center, 0.03 zoom)
  for (let dx = -0.03; dx <= 0.031; dx += 0.015) {
    for (let dy = -0.03; dy <= 0.031; dy += 0.015) {
      for (let dz = -0.06; dz <= 0.061; dz += 0.03) {
        test(bestMed.framingCenterUV[0] + dx, bestMed.framingCenterUV[1] + dy, bestMed.zoom + dz);
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Full 573-frame verification across ALL themes on top candidates
  const top = candidates.slice(0, 24);
  for (const cand of top) {
    const candCfg = { ...baseCfg, framingCenterUV: cand.framingCenterUV, zoom: cand.zoom };
    try {
      const full = verifyFramingFull(candCfg, metas);
      if (full.allInBounds) {
        return {
          framingCenterUV: cand.framingCenterUV,
          zoom: cand.zoom,
          summary: {
            minCoverage: round(full.minCoverage, 4),
            maxMargin: round(full.maxMargin, 4),
            minScale: round(full.minScale, 4),
            maxScale: round(full.maxScale, 4),
            edgeMaxCoC: round(full.edgeMaxCoC, 4),
            sharpnessPass: full.sharpnessPass,
          },
        };
      }
    } catch {
      // Try next top candidate.
    }
  }

  throw new Error(
    `No framing candidate for shot "${baseCfg.id}" passed full 573-frame verification across all themes.`
  );
}

function rotate2D([x, y], deg) {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - y * s, x * s + y * c];
}

function measurePointerClearance(cfg, metas) {
  let minWindowGap = Infinity;
  let minViewportInset = Infinity;
  let samples = 0;

  for (const meta of metas) {
    const w = meta.windowRect;
    const { width, height } = meta.stage;
    const control = meta.heroSharpRects?.control;
    const plane = control?.plane ?? 'parent';

    for (let i = 0; i <= 572; i++) {
      const f = i / 4;
      const ev = engine.evaluateTimeline(f, cfg, meta);
      const cursor = ev.cursor;
      if (!(cursor?.alpha > 0)) continue;
      samples++;

      const check = (shotLens, cur) => {
        if (!(cur?.alpha > 0)) return true;
        const { rect, bounds, uv } = cur;
        for (const b of [bounds, rect]) {
          if (!b || b.w <= 0 || b.h <= 0) return false;
          const gap = Math.min(
            (Math.min(uv[0], b.x) - w.x) * width,
            (Math.min(uv[1], b.y) - w.y) * height,
            (w.x + w.w - Math.max(uv[0], b.x + b.w)) * width,
            (w.y + w.h - Math.max(uv[1], b.y + b.h)) * height
          );
          if (gap < 8.5) return false;
          minWindowGap = Math.min(minWindowGap, gap);
        }
        const corners = engine.projectRectUV(shotLens, meta, f, { ...rect, plane });
        const inset = Math.min(
          ...corners.map(([x]) => x * VIEWPORT_W),
          ...corners.map(([, y]) => y * VIEWPORT_H),
          ...corners.map(([x]) => (1 - x) * VIEWPORT_W),
          ...corners.map(([, y]) => (1 - y) * VIEWPORT_H)
        );
        if (inset < 8.5) return false;
        minViewportInset = Math.min(minViewportInset, inset);
        return true;
      };

      if (!check(cfg, cursor)) return null;
      if (cfg.lesson?.angle) {
        const lesson = engine.resolveLens(cfg, f, { lesson: true });
        if (!check(lesson, engine.evaluateTimeline(f, lesson, meta).cursor)) return null;
      }
      if (ev.press > 0.95 && control) {
        const [u, v] = cursor.uv;
        if (!(u > control.x && u < control.x + control.w && v > control.y && v < control.y + control.h)) {
          return null;
        }
      }
      if (cfg.pointer?.trigger && ev.modal?.press > 0.95 && meta.triggerRect) {
        const [u, v] = cursor.uv;
        const tr = meta.triggerRect;
        if (!(u > tr.x && u < tr.x + tr.w && v > tr.y && v < tr.y + tr.h)) {
          return null;
        }
      }
    }
  }

  if (samples === 0) return null;
  return { minWindowGap, minViewportInset, samples };
}

function solvePointer(fittedCfg, metas) {
  const refMeta = metas[0];
  const control = refMeta.heroSharpRects?.control;
  if (!control) return null;

  const pCfg = typeof fittedCfg.pointer === 'object' ? fittedCfg.pointer : {};
  const hotspot = pCfg.hotspot ?? [0.5, 0.5];
  const aimUV = [control.x + control.w * hotspot[0], control.y + control.h * hotspot[1]];
  const [wx, wy] = rectCenter(refMeta.windowRect);
  const { width, height } = refMeta.stage;

  // Direction pointing from control hotspot toward interior center of window
  let dx = (wx - aimUV[0]) * width;
  let dy = (wy - aimUV[1]) * height;
  const dist = Math.hypot(dx, dy);
  const baseDir = dist > 4 ? [dx / dist, dy / dist] : [-0.7, 0.71];

  const isTrigger = Boolean(pCfg.trigger && fittedCfg.modal && refMeta.triggerRect);
  const trigOffset = isTrigger
    ? [
        Math.round((rectCenter(refMeta.triggerRect)[0] - aimUV[0]) * width),
        Math.round((rectCenter(refMeta.triggerRect)[1] - aimUV[1]) * height),
      ]
    : null;

  const angleOffsets = [0, 28, -28, 55, -55, 90, -90, 180];
  const scales = [1.0, 0.75, 0.55, 0.35, 0.2];
  const tiers = [
    { minWin: 12, minVp: 16 },
    { minWin: 9, minVp: 10 },
    { minWin: 8.5, minVp: 8.5 },
  ];

  const candidates = [];

  for (const angle of angleOffsets) {
    const dir = rotate2D(baseDir, angle);
    const perp = [-dir[1], dir[0]];
    for (const s of scales) {
      const fromDist = 110 * s;
      const toDist = 105 * s;
      const from = isTrigger
        ? [
            trigOffset,
            [
              Math.round(trigOffset[0] * 0.62 + perp[0] * 18 * s),
              Math.round(trigOffset[1] * 0.62 + perp[1] * 18 * s),
            ],
            [
              Math.round(trigOffset[0] * 0.25 + perp[0] * 10 * s),
              Math.round(trigOffset[1] * 0.25 + perp[1] * 10 * s),
            ],
          ]
        : [
            [Math.round(dir[0] * fromDist + perp[0] * 24 * s), Math.round(dir[1] * fromDist + perp[1] * 24 * s)],
            [Math.round(dir[0] * fromDist * 0.62 - perp[0] * 16 * s), Math.round(dir[1] * fromDist * 0.62 - perp[1] * 16 * s)],
            [Math.round(dir[0] * fromDist * 0.28 + perp[0] * 8 * s), Math.round(dir[1] * fromDist * 0.28 + perp[1] * 8 * s)],
          ];

      // Depart slightly rotated from arrival for a natural sweep arc
      const exitDir = rotate2D(dir, angle === 0 ? 22 : -22);
      const exitPerp = [-exitDir[1], exitDir[0]];
      const to = [
        [Math.round(exitDir[0] * toDist * 0.28 + exitPerp[0] * 10 * s), Math.round(exitDir[1] * toDist * 0.28 + exitPerp[1] * 10 * s)],
        [Math.round(exitDir[0] * toDist * 0.66 - exitPerp[0] * 12 * s), Math.round(exitDir[1] * toDist * 0.66 - exitPerp[1] * 12 * s)],
        [Math.round(exitDir[0] * toDist + exitPerp[0] * 16 * s), Math.round(exitDir[1] * toDist + exitPerp[1] * 16 * s)],
      ];

      const travel = isTrigger ? Math.hypot(to[2][0], to[2][1]) : Math.hypot(from[0][0], from[0][1]);
      candidates.push({ from, to, travel });
    }
  }

  for (const tier of tiers) {
    let best = null;
    for (const cand of candidates) {
      const pointer = { ...pCfg, from: cand.from, to: cand.to };
      const candCfg = { ...fittedCfg, pointer };
      const clearance = measurePointerClearance(candCfg, metas);
      if (!clearance) continue;
      if (clearance.minWindowGap < tier.minWin || clearance.minViewportInset < tier.minVp) continue;

      const travelBonus = cand.travel >= 50 && cand.travel <= 120
        ? 40
        : cand.travel < 50
          ? cand.travel * 0.6
          : Math.max(0, 40 - (cand.travel - 120) * 0.5);
      const score = Math.min(clearance.minWindowGap, 40) * 1.2 + Math.min(clearance.minViewportInset, 60) * 0.8 + travelBonus;
      if (!best || score > best.score) {
        best = {
          from: cand.from,
          to: cand.to,
          minWindowGap: round(clearance.minWindowGap, 2),
          minViewportInset: round(clearance.minViewportInset, 2),
          score,
        };
      }
    }
    if (best) {
      return {
        from: best.from,
        to: best.to,
        minWindowGap: best.minWindowGap,
        minViewportInset: best.minViewportInset,
      };
    }
  }

  throw new Error(
    `No safe pointer path found for shot "${fittedCfg.id}" with >= 8.5 pt window clearance and >= 8.5 px viewport inset across all themes.`
  );
}

export async function fit({ specFile, spec, root, shots, themes, write = false }) {
  const release = {
    title: spec.title,
    version: spec.version,
    themes: spec.themes,
    lightTheme: spec.lightTheme,
    shots: spec.shots.map(({ capture, ...cfg }, i) => ({
      index: String(i + 1).padStart(2, '0'),
      ...cfg,
    })),
  };
  engine.configure(release);

  const results = [];
  for (const shot of shots) {
    const cfg = engine.SHOT_CONFIGS[shot.id];
    const metas = themes.map(theme =>
      JSON.parse(readFileSync(join(root, 'layers', shot.id, theme, 'meta.json'), 'utf8'))
    );

    const framingFit = solveFraming(cfg, metas);
    const fittedCfg = {
      ...cfg,
      framingCenterUV: framingFit.framingCenterUV,
      zoom: framingFit.zoom,
    };

    const pointerFit = cfg.pointer ? solvePointer(fittedCfg, metas) : null;
    results.push({
      id: shot.id,
      framingCenterUV: framingFit.framingCenterUV,
      zoom: framingFit.zoom,
      framing: framingFit.summary,
      ...(pointerFit && {
        pointer: { from: pointerFit.from, to: pointerFit.to },
        pointerClearance: {
          minWindowGapPt: pointerFit.minWindowGap,
          minViewportInsetPx: pointerFit.minViewportInset,
        },
      }),
    });
  }

  if (write && specFile) {
    const rawSpec = JSON.parse(readFileSync(specFile, 'utf8'));
    const byId = new Map(results.map(r => [r.id, r]));
    for (const rawShot of rawSpec.shots) {
      const fitted = byId.get(rawShot.id);
      if (!fitted) continue;
      rawShot.framingCenterUV = fitted.framingCenterUV;
      rawShot.zoom = fitted.zoom;
      if (fitted.pointer) {
        if (rawShot.pointer === true || rawShot.pointer === undefined) {
          rawShot.pointer = { from: fitted.pointer.from, to: fitted.pointer.to };
        } else if (rawShot.pointer && typeof rawShot.pointer === 'object') {
          rawShot.pointer = {
            ...rawShot.pointer,
            from: fitted.pointer.from,
            to: fitted.pointer.to,
          };
        }
      }
    }
    writeFileSync(specFile, JSON.stringify(rawSpec, null, 2) + '\n');
  }

  const output = { shots: results, written: Boolean(write && specFile) };
  console.log(JSON.stringify(output, null, 2));
  return { shots: results };
}
