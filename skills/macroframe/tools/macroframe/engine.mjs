/**
 * Deterministic WebGL2 track, depth of field and captured control layers.
 * All measured rectangles use top-left stage UVs. Motion and insets use
 * stage points unless a field denotes UV, world distance or milliseconds.
 */
export let ENGINE_VERSION;
export const SHOT_CONFIGS = Object.create(null);
let themes = [];
let lightTheme;
let firstShot;
let measurements;

export function configure(spec) {
  if (!spec?.version || !Array.isArray(spec.shots) || !spec.shots.length ||
      !Array.isArray(spec.themes) || !spec.themes.length ||
      !spec.themes.every(theme => typeof theme === 'string' && theme.length) ||
      (spec.lightTheme != null && !spec.themes.includes(spec.lightTheme))) {
    throw new TypeError('Expected a version, shots and a list of themes including the designated light theme');
  }
  const configs = Object.create(null);
  for (const cfg of spec.shots) {
    if (typeof cfg?.id !== 'string' || !cfg.id || Object.hasOwn(configs, cfg.id)) {
      throw new TypeError('Each shot needs a unique string id');
    }
    if (cfg.surfaceLift && cfg.persistentPlate) throw new Error('Incompatible surface modes for ' + cfg.id);
    configs[cfg.id] = cfg;
  }
  for (const id of Object.keys(SHOT_CONFIGS)) delete SHOT_CONFIGS[id];
  Object.assign(SHOT_CONFIGS, configs);
  firstShot = spec.shots[0].id;
  measurements = spec.checks;
  themes = [...spec.themes];
  lightTheme = spec.lightTheme;
  ENGINE_VERSION = spec.version;
  return SHOT_CONFIGS;
}

export const CAMERA_DEFAULTS = Object.freeze({
  fovYDeg: 8.0,
  near: 1.5,
  far: 55.0,
  camRollDeg: -19.5787,
  tiltRxDeg: -50.0,
  tableSpinDeg: 47.0,
  risingBaselineDeg: 15.0,
  uprightAngleDeg: 129.48,
  cornerAngleDeg: 114.48,
  isofocusAngleDeg: -19.58,
  focusCrossTextDeg: 34.58,
  baseCameraDist: 14.5,
  parentZ: 0.0,
  shadowZ: 0.0005,
  elevatedZ: 0.036,
  coplanarZ: 0.0005,
  stageWidth: 3.0,
  stageHeight: 2.0,
});

export const CHOREOGRAPHY = Object.freeze({
  durationSec: 6.0,
  fpsRef: 24,
  totalFrames: 144,
  beats: Object.freeze({
    establish: [0, 17],
    enterAndRack: [18, 50],
    commit: [54, 74],
    settledHold: [76, 114],
    loopReturn: [116, 141],
    loopRest: [142, 143],
  }),
  settledFrame: 96,
});

const DEFAULT_MOVE = Object.freeze({
  name: 'push', beats: [0, 88, 104, 143], travel: [0, 0, 0.45],
});
const DEFAULT_APERTURE = 1.32;
const DEFAULT_KNEE = 0.78;
const SHINE_DEFAULTS = Object.freeze({angle:117,width:.34,strength:.73,softness:.91});
const depthBias = cfg => cfg.parentDepthBias ?? (cfg.persistentPlate ? 0 : 0.22);
const elevatedZ = cfg => cfg.persistentPlate ? 0 : cfg.elevatedZ ?? CAMERA_DEFAULTS.elevatedZ;

export function cubicBezier(p1x, p1y, p2x, p2y) {
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) {
      const mt = 1 - t;
      const cx = 3 * mt * mt * t * p1x + 3 * mt * t * t * p2x + t * t * t;
      const dx = 3 * mt * mt * p1x + 6 * mt * t * (p2x - p1x) + 3 * t * t * (1 - p2x);
      if (Math.abs(dx) < 1e-6) break;
      t = Math.max(0, Math.min(1, t - (cx - x) / dx));
    }
    const mt = 1 - t;
    return 3 * mt * mt * t * p1y + 3 * mt * t * t * p2y + t * t * t;
  };
}

const easeEnter = cubicBezier(0.22, 1.0, 0.36, 1.0);
const easeReturn = cubicBezier(0.45, 0.0, 0.25, 1.0);
const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const lerp = (a, b, t) => a + (b - a) * t;
const deg2rad = (d) => (d * Math.PI) / 180;

// ---- Minimal column-major 4x4 matrix math ----
function mat4Identity() {
  return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
}
function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}
function mat4Perspective(fovYRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovYRad / 2);
  const nf = 1.0 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}
function mat4Translate(x, y, z) {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}
function mat4Scale(sx, sy, sz) {
  const m = mat4Identity();
  m[0] = sx; m[5] = sy; m[10] = sz;
  return m;
}
function mat4RotateX(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = mat4Identity();
  m[5] = c; m[6] = s; m[9] = -s; m[10] = c;
  return m;
}
function mat4RotateZ(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = mat4Identity();
  m[0] = c; m[1] = s; m[4] = -s; m[5] = c;
  return m;
}
function mat4TransformPoint(m, p) {
  const x = p[0], y = p[1], z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
function mat4ProjectPoint(m, p) {
  const x = p[0], y = p[1], z = p[2];
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  const invW = Math.abs(cw) > 1e-8 ? 1.0 / cw : 1.0;
  return [cx * invW, cy * invW, cz * invW, cw];
}
function mat4Invert(a) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return null;
  det = 1.0 / det;
  const out = new Float32Array(16);
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}
function mat4ScaleAroundPivot(px, py, sx, sy) {
  return mat4Mul(mat4Translate(px, py, 0), mat4Mul(mat4Scale(sx, sy, 1), mat4Translate(-px, -py, 0)));
}
function uvToLocal(u, v) {
  return [
    (u - 0.5) * CAMERA_DEFAULTS.stageWidth,
    (0.5 - v) * CAMERA_DEFAULTS.stageHeight,
  ];
}
function uvRectToLocal(r) {
  if (!r) return [0, 0, 0, 0];
  const x0 = (r.x - 0.5) * CAMERA_DEFAULTS.stageWidth;
  const y0 = (0.5 - (r.y + r.h)) * CAMERA_DEFAULTS.stageHeight;
  const w = r.w * CAMERA_DEFAULTS.stageWidth;
  const h = r.h * CAMERA_DEFAULTS.stageHeight;
  return [x0, y0, w, h];
}
function rectCenterUV(rect) {
  if (!rect) return [0.5, 0.5];
  return [rect.x + rect.w * 0.5, rect.y + rect.h * 0.5];
}

export function getShotCamera(shotCfg) {
  const c = shotCfg?.camera || {};
  return {
    tiltRxDeg: c.tiltRxDeg ?? CAMERA_DEFAULTS.tiltRxDeg,
    tableSpinDeg: c.tableSpinDeg ?? CAMERA_DEFAULTS.tableSpinDeg,
    camRollDeg: c.camRollDeg ?? CAMERA_DEFAULTS.camRollDeg,
  };
}

export function buildShotRotationMatrix(cam) {
  const rx = cam?.tiltRxDeg ?? CAMERA_DEFAULTS.tiltRxDeg;
  const spin = cam?.tableSpinDeg ?? CAMERA_DEFAULTS.tableSpinDeg;
  const roll = cam?.camRollDeg ?? CAMERA_DEFAULTS.camRollDeg;
  return mat4Mul(
    mat4RotateZ(deg2rad(roll)),
    mat4Mul(mat4RotateX(deg2rad(rx)), mat4RotateZ(deg2rad(spin)))
  );
}

export function computeShotCameraMetrics(shotCfg) {
  const cam = getShotCamera(shotCfg);
  const mRot = buildShotRotationMatrix(cam);
  const risingBaselineDeg = (Math.atan2(mRot[1], mRot[0]) * 180) / Math.PI;
  const uprightAngleDeg = (Math.atan2(mRot[5], mRot[4]) * 180) / Math.PI;
  const cornerAngleDeg = uprightAngleDeg - risingBaselineDeg;
  return {
    ...cam,
    zoom: shotCfg?.zoom ?? 2.48,
    elevatedZ: elevatedZ(shotCfg ?? {}),
    focusRowAlign: shotCfg?.focusRowAlign ?? 0.0,
    focusKnee: shotCfg?.focusKnee ?? DEFAULT_KNEE,
    parentDepthBias: depthBias(shotCfg ?? {}),
    risingBaselineDeg: Number(risingBaselineDeg.toFixed(3)),
    uprightAngleDeg: Number(uprightAngleDeg.toFixed(3)),
    cornerAngleDeg: Number(cornerAngleDeg.toFixed(3)),
  };
}

export function computeCameraPairwiseDelta(shotConfigs = SHOT_CONFIGS) {
  const entries = Object.entries(shotConfigs);
  const mats = Object.create(null);
  const shotAngles = Object.create(null);
  const rxs = [], spins = [], rolls = [];
  for (const [id, cfg] of entries) {
    const metrics = computeShotCameraMetrics(cfg);
    shotAngles[id] = metrics;
    mats[id] = buildShotRotationMatrix(metrics);
    rxs.push(metrics.tiltRxDeg);
    spins.push(metrics.tableSpinDeg);
    rolls.push(metrics.camRollDeg);
  }
  const pairs = [];
  let minDeg = Infinity;
  let maxDeg = 0;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [idA] = entries[i];
      const [idB] = entries[j];
      const a = mats[idA];
      const b = mats[idB];
      let trace = 0;
      for (let col = 0; col < 3; col++) {
        for (let row = 0; row < 3; row++) {
          trace += a[col * 4 + row] * b[col * 4 + row];
        }
      }
      const cosTheta = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
      const deg = Number(((Math.acos(cosTheta) * 180) / Math.PI).toFixed(3));
      pairs.push({ a: idA, b: idB, deg });
      if (deg < minDeg) minDeg = deg;
      if (deg > maxDeg) maxDeg = deg;
    }
  }
  return {
    family: `Telephoto Oblique (${ENGINE_VERSION})`,
    informationalOnly: true,
    minDeg: Number((Number.isFinite(minDeg) ? minDeg : 0).toFixed(3)),
    maxDeg: Number(maxDeg.toFixed(3)),
    rangeRxDeg: [Math.min(...rxs), Math.max(...rxs)],
    rangeSpinDeg: [Math.min(...spins), Math.max(...spins)],
    rangeRollDeg: [Math.min(...rolls), Math.max(...rolls)],
    shotAngles,
    pairs,
  };
}

export function computeEffectiveCamZ(mv, localX, localY, z, focusRowAlign = 0.0, focusLocalX = 0.0) {
  const mvPos = mat4TransformPoint(mv, [localX, localY, z]);
  const camZ = -mvPos[2];
  if (!(focusRowAlign > 0.0)) return camZ;
  const camZSlopeX = -mv[2];
  return camZ - focusRowAlign * camZSlopeX * (localX - focusLocalX);
}

// C² smooth thin-lens CoC roll-off: coc = d² / (d² + knee²), zero C0 deadzone shelf
export function computeAbsCoC(effectiveCamZ, focusCamZ, aperture, focusKnee = 0.52) {
  const diff = effectiveCamZ - focusCamZ;
  const d = Math.abs(diff) * aperture;
  const k = Math.max(0.001, focusKnee);
  return clamp01((d * d) / (d * d + k * k));
}

// The depth field on the parent is affine in local XY. Invert the actual
// blur curve and intersect its plane with the parent, BEFORE projection.
// Null means there is no unique line (face on, or the iris is shut).
export function focusContour(mats, cfg, ev, signedCoC) {
  const a = cfg.aperture ?? DEFAULT_APERTURE;
  const c = Math.abs(signedCoC);
  if (a < 1e-5 || c >= 1) return null;
  const k = Math.max(.001, cfg.focusKnee ?? DEFAULT_KNEE);
  const z = Math.sign(signedCoC) * Math.sqrt(c / (1 - c)) * k / a;
  const {mv, focusRowAlign, focusLocalX, focusCamZ} = mats;
  const dx = -mv[2] * (1 - focusRowAlign), dy = -mv[6];
  const size = Math.hypot(dx,dy);
  if (size < .0001) return null;
  const offset = computeEffectiveCamZ(mv,0,0,0,focusRowAlign,focusLocalX)
    + depthBias(cfg)*ev.focusOnElevated - focusCamZ;
  const t = (z-offset) / size;
  if (Math.abs(t)>5) return null;
  return [-1,1].map(s=>[
    .5 + (dx*t-dy*s) / (size*CAMERA_DEFAULTS.stageWidth),
    .5 - (dy*t+dx*s) / (size*CAMERA_DEFAULTS.stageHeight),
  ]);
}

export function computeShotMatrices(shotCfg, meta, ev, aspect = 16 / 9) {
  const cam = getShotCamera(shotCfg);
  const mRot = buildShotRotationMatrix(cam);
  const effZoom = shotCfg.zoom ?? 2.48;
  const proj = mat4Perspective(
    deg2rad(CAMERA_DEFAULTS.fovYDeg / effZoom),
    aspect,
    CAMERA_DEFAULTS.near,
    CAMERA_DEFAULTS.far
  );
  const camDist = CAMERA_DEFAULTS.baseCameraDist + (shotCfg.standoff ?? 0) - (ev?.dollyZ ?? 0);
  const baseCenterUV = shotCfg.cameraCenterUV || shotCfg.framingCenterUV || meta?.framingCenterUV || [0.5, 0.5];
  const fOff = shotCfg.framingOffsetUV || [0.0, 0.0];
  const fCenterUV = [baseCenterUV[0] + fOff[0], baseCenterUV[1] + fOff[1]];
  const fCenterLocal = uvToLocal(fCenterUV[0], fCenterUV[1]);
  const fCenterRot = mat4TransformPoint(mRot, [fCenterLocal[0], fCenterLocal[1], 0]);
  const driftX = ev?.driftXY?.[0] || 0;
  const driftY = ev?.driftXY?.[1] || 0;
  const mOffset = mat4Translate(-fCenterRot[0] + driftX, -fCenterRot[1] + driftY, -fCenterRot[2]);
  const mView = mat4Translate(0, 0, -camDist);
  const mv = mat4Mul(mView, mat4Mul(mOffset, mRot));
  const mvp = mat4Mul(proj, mv);

  // Each surface shares the stage XY transform in flight. Its shadow
  // stays at z=0 and the vertex shader translates the sole cutout in +Z.
  let mvShadow = mv;
  let mvpShadow = mvp;
  let mvPanel = mv;
  let mvpPanel = mvp;
  let rayCompXY = [0, 0];
  let panelTransform = mat4Identity();
  const liftedZ = ev.liftedZ;
  if (meta?.panelRect && shotCfg.rayCompensateLift) {
    const baseLocal = uvRectToLocal(meta.panelRect);
    const pivotX = baseLocal[0] + baseLocal[2] * 0.5;
    const pivotY = baseLocal[1] + baseLocal[3] * 0.5;

    const s = lerp(0.965, 1.0, ev?.reveal ?? 1.0);
    const localXform = mat4ScaleAroundPivot(pivotX, pivotY, s, s);

    // Shadows stay grounded on the parent/wallpaper plane (never shifted by rayCompensateLift)
    panelTransform = localXform;
    mvShadow = mat4Mul(mv, localXform);
    mvpShadow = mat4Mul(proj, mvShadow);

    // Scale locally before translating along the viewing ray.
    if (shotCfg.rayCompensateLift && liftedZ > 0.0) {
      const det = mRot[0] * mRot[5] - mRot[4] * mRot[1];
      if (Math.abs(det) > 1e-8) {
        const bx = -mRot[8] * liftedZ;
        const by = -mRot[9] * liftedZ;
        const dx = (bx * mRot[5] - by * mRot[4]) / det;
        const dy = (mRot[0] * by - mRot[1] * bx) / det;
        rayCompXY = [dx, dy];
        panelTransform = mat4Mul(mat4Translate(dx, dy, 0), localXform);
        mvPanel = mat4Mul(mv, panelTransform);
        mvpPanel = mat4Mul(proj, mvPanel);
      } else {
        mvPanel = mvShadow;
        mvpPanel = mvpShadow;
      }
    } else {
      mvPanel = mvShadow;
      mvpPanel = mvpShadow;
    }
  }

  // Resolve camera-space focus depth at each anchor's ACTUAL layer height & transform
  const anchorCamZ = (anchor) => {
    const loc = uvToLocal(anchor.uv[0], anchor.uv[1]);
    const useElev = anchor.plane === 'elevated' && !shotCfg.persistentPlate;
    const mat = useElev ? mvPanel : mv;
    const z = useElev ? liftedZ : CAMERA_DEFAULTS.parentZ;
    return -mat4TransformPoint(mat, [loc[0], loc[1], z])[2];
  };
  const focusCamZ = lerp(anchorCamZ(ev.focusA), anchorCamZ(ev.focusB), ev.focusMix);
  const focusCenterUV = [
    lerp(ev.focusA.uv[0], ev.focusB.uv[0], ev.focusMix),
    lerp(ev.focusA.uv[1], ev.focusB.uv[1], ev.focusMix),
  ];
  const focusLocalX = uvToLocal(focusCenterUV[0], focusCenterUV[1])[0];

  return {
    cam,
    mRot,
    proj,
    mv,
    mvp,
    mvShadow,
    mvpShadow,
    mvPanel,
    mvpPanel,
    liftedZ,
    rayCompXY,
    panelTransform,
    effZoom,
    focusCamZ,
    focusCenterUV,
    focusLocalX,
    focusRowAlign: shotCfg.focusRowAlign ?? 0.0,
  };
}

function normalizeHeroSharpRects(meta, shotCfg) {
  const raw = meta?.heroSharpRects;
  const out = [];
  const defaultPlane = shotCfg.persistentPlate ? 'parent' : 'elevated';
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (!item || typeof item !== 'object') continue;
      const r = item.rect && typeof item.rect === 'object' ? item.rect : item;
      if (typeof r.x !== 'number' || typeof r.y !== 'number' || typeof r.w !== 'number' || typeof r.h !== 'number') continue;
      const key = String(item.id || item.name || item.label || `hero_${i}`);
      out.push({ key, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, plane: item.plane || defaultPlane });
    }
  } else if (raw && typeof raw === 'object') {
    for (const [key, item] of Object.entries(raw)) {
      if (!item || typeof item !== 'object') continue;
      const r = item.rect && typeof item.rect === 'object' ? item.rect : item;
      if (typeof r.x !== 'number' || typeof r.y !== 'number' || typeof r.w !== 'number' || typeof r.h !== 'number') continue;
      out.push({ key, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, plane: item.plane || defaultPlane });
    }
  }
  if (out.length === 0 && meta?.panelRect) {
    out.push({ key: 'panelCenter', rect: meta.panelRect, plane: defaultPlane });
  } else if (out.length === 0 && meta?.anchors?.commit) {
    out.push({ key: 'commit', rect: meta.anchors.commit, plane: meta.anchors.commit.plane ?? defaultPlane });
  }
  return out;
}

// Project stage UVs into top-left screen UVs, clockwise from the source top left.
export function projectRectUV(cfg, meta, frame, rect, aspect = 16 / 9) {
  const mats = computeShotMatrices(cfg, meta, evaluateTimeline(frame, cfg, meta), aspect);
  const raised = rect.plane === 'elevated' && !cfg.persistentPlate;
  const mvp = raised ? mats.mvpPanel : mats.mvp;
  const z = raised ? mats.liftedZ : CAMERA_DEFAULTS.parentZ;
  const { x, y, w, h } = rect;
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([u, v]) => {
    const [nx, ny] = mat4ProjectPoint(mvp, [...uvToLocal(u, v), z]);
    return [(1 + nx) / 2, (1 - ny) / 2];
  });
}

export function auditShotSharpness(shotCfg, meta, frame = CHOREOGRAPHY.settledFrame, aspect = 16 / 9) {
  const ev = evaluateTimeline(frame, shotCfg, meta);
  const mats = computeShotMatrices(shotCfg, meta, ev, aspect);
  const camMetrics = computeShotCameraMetrics(shotCfg);
  const targets = shotCfg.focusChecks?.find(check=>check.frame===frame)?.anchors;
  const heroEntries = targets ? targets.map(key=>{
    const rect=meta.anchors?.[key];
    if (!rect) throw new Error('Unknown focus check anchor: ' + key);
    return {key,rect,plane:rect.plane ?? 'parent'};
  }) : normalizeHeroSharpRects(meta, shotCfg);
  const focusKnee = shotCfg.focusKnee ?? DEFAULT_KNEE;
  const parentBias = depthBias(shotCfg) * ev.focusOnElevated;
  const hasElevatedHero = !shotCfg.persistentPlate && heroEntries.some((h) => h.plane === 'elevated');

  const sampleUV = (u, v, plane) => {
    const loc = uvToLocal(u, v);
    const useElev = plane === 'elevated' && !shotCfg.persistentPlate;
    const matMV = useElev ? mats.mvPanel : mats.mv;
    const matMVP = useElev ? mats.mvpPanel : mats.mvp;
    const z = useElev ? mats.liftedZ : CAMERA_DEFAULTS.parentZ;
    const bias = useElev ? 0.0 : parentBias;
    const effectiveCamZ = computeEffectiveCamZ(matMV, loc[0], loc[1], z, mats.focusRowAlign, mats.focusLocalX) + bias;
    const aperture = (useElev ? shotCfg.panelAperture : null) ?? shotCfg.aperture ?? DEFAULT_APERTURE;
    const absCoC = computeAbsCoC(effectiveCamZ, mats.focusCamZ, aperture, focusKnee);
    const [ndcX, ndcY] = mat4ProjectPoint(matMVP, [loc[0], loc[1], z]);
    return {
      u, v,
      ndcX: Number(ndcX.toFixed(4)),
      ndcY: Number(ndcY.toFixed(4)),
      effectiveCamZ: Number(effectiveCamZ.toFixed(4)),
      absCoC: Number(absCoC.toFixed(4)),
    };
  };

  let allInBounds = heroEntries.length > 0;
  let maxHeroCenterCoC = 0;
  let maxHeroCornerCoC = 0;
  const heroRects = [];

  for (const { key, rect, plane } of heroEntries) {
    const cUV = rectCenterUV(rect);
    const center = sampleUV(cUV[0], cUV[1], plane);
    const corners = [
      sampleUV(rect.x, rect.y, plane),
      sampleUV(rect.x + rect.w, rect.y, plane),
      sampleUV(rect.x, rect.y + rect.h, plane),
      sampleUV(rect.x + rect.w, rect.y + rect.h, plane),
    ];
    const centerMaxNdc = Math.max(Math.abs(center.ndcX), Math.abs(center.ndcY));
    const cornerMaxNdc = Math.max(...corners.map((c) => Math.max(Math.abs(c.ndcX), Math.abs(c.ndcY))));
    const cornerMaxCoC = Math.max(...corners.map((c) => c.absCoC));

    const inBounds = centerMaxNdc <= 0.94 && cornerMaxNdc <= 0.94;

    if (!inBounds) allInBounds = false;

    const isFocusedHero = !hasElevatedHero || plane === 'elevated';
    if (isFocusedHero) {
      if (center.absCoC > maxHeroCenterCoC) maxHeroCenterCoC = center.absCoC;
      if (cornerMaxCoC > maxHeroCornerCoC) maxHeroCornerCoC = cornerMaxCoC;
    }

    heroRects.push({
      key,
      plane,
      isFocusedHero,
      inBounds,
      centerMaxNdc: Number(centerMaxNdc.toFixed(4)),
      cornerMaxNdc: Number(cornerMaxNdc.toFixed(4)),
      centerCoC: center.absCoC,
      cornerMaxCoC: Number(cornerMaxCoC.toFixed(4)),
    });
  }

  // Evaluate parentCenterCoC right beneath the elevated panel center (z = 0.0 + parentDepthBias)
  const panelCenterUV = meta?.panelRect
    ? rectCenterUV(meta.panelRect)
    : (shotCfg.framingCenterUV || meta?.framingCenterUV || [0.5, 0.5]);
  const panelCenterLocal = uvToLocal(panelCenterUV[0], panelCenterUV[1]);
  const parentCenterCamZ = computeEffectiveCamZ(
    mats.mv,
    panelCenterLocal[0],
    panelCenterLocal[1],
    CAMERA_DEFAULTS.parentZ,
    mats.focusRowAlign,
    mats.focusLocalX
  ) + parentBias;
  const parentCenterCoC = Number(
    computeAbsCoC(parentCenterCamZ, mats.focusCamZ, shotCfg.aperture ?? DEFAULT_APERTURE, focusKnee).toFixed(4)
  );

  // Sample viewport perimeter on parent plane (z = 0 + parentBias) via exact inverse MVP to measure telephoto edge bokeh
  let edgeMaxCoC = 0;
  const invMvp = mat4Invert(mats.mvp);
  if (invMvp) {
    const edgeCoords = [
      [-0.95, -0.95], [0.0, -0.95], [0.95, -0.95],
      [-0.95,  0.0],                [0.95,  0.0],
      [-0.95,  0.95], [0.0,  0.95], [0.95,  0.95],
      [-0.50, -0.95], [0.50, -0.95], [-0.50, 0.95], [0.50, 0.95],
      [-0.95, -0.50], [-0.95, 0.50], [0.95, -0.50], [0.95, 0.50],
    ];
    const halfW = CAMERA_DEFAULTS.stageWidth * 0.5;
    const halfH = CAMERA_DEFAULTS.stageHeight * 0.5;
    for (const [nx, ny] of edgeCoords) {
      const pNear = mat4ProjectPoint(invMvp, [nx, ny, -1]);
      const pFar = mat4ProjectPoint(invMvp, [nx, ny, 1]);
      const dz = pFar[2] - pNear[2];
      if (Math.abs(dz) < 1e-8) continue;
      const t = -pNear[2] / dz;
      const lx = pNear[0] + t * (pFar[0] - pNear[0]);
      const ly = pNear[1] + t * (pFar[1] - pNear[1]);
      let coc;
      if (Math.abs(lx) <= halfW && Math.abs(ly) <= halfH) {
        const effZ = computeEffectiveCamZ(mats.mv, lx, ly, CAMERA_DEFAULTS.parentZ, mats.focusRowAlign, mats.focusLocalX) + parentBias;
        coc = computeAbsCoC(effZ, mats.focusCamZ, shotCfg.aperture ?? DEFAULT_APERTURE, focusKnee);
      } else {
        coc = 0.80; // Mode 4 extended desktop surround outAux.g
      }
      if (coc > edgeMaxCoC) edgeMaxCoC = coc;
    }
  }

  maxHeroCenterCoC = Number(maxHeroCenterCoC.toFixed(4));
  maxHeroCornerCoC = Number(maxHeroCornerCoC.toFixed(4));
  edgeMaxCoC = Number(edgeMaxCoC.toFixed(4));

  return {
    shotId: shotCfg.id,
    frame: Number(frame.toFixed(2)),
    camera: camMetrics,
    focusCamZ: Number(mats.focusCamZ.toFixed(4)),
    focusCenterUV: mats.focusCenterUV.map((v) => Number(v.toFixed(5))),
    focusLocalX: Number(mats.focusLocalX.toFixed(5)),
    liftedZ: Number(mats.liftedZ.toFixed(4)),
    allInBounds,
    maxHeroCenterCoC,
    maxHeroCornerCoC,
    parentCenterCoC,
    edgeMaxCoC,
    heroRects,
    sharpnessPass:
      allInBounds &&
      maxHeroCenterCoC <= 0.14 &&
      maxHeroCornerCoC <= 0.28 &&
      // A seated face and its bed occupy exactly the same focal plane.
      (shotCfg.persistentPlate || (shotCfg.surfaceLift && mats.liftedZ === 0 &&
        frame !== CHOREOGRAPHY.settledFrame) || parentCenterCoC >= 0.14) &&
      edgeMaxCoC >= 0.40,
  };
}

export function getBeatLabel(f) {
  if (f < 18) return 'Establish';
  if (f < 54) return 'Rack focus';
  if (f < 76) return 'Commit';
  if (f < 116) return 'Settled Hold';
  if (f < 142) return 'Loop Return';
  return 'Loop Rest';
}

// Quintic ease has zero acceleration and velocity at both stops. Feeding
// every camera axis from this scalar makes the return retrace the same ray.
function smoother(a, b, f) {
  const x = clamp01((f - a) / (b - a));
  return x ** 3 * (10 + x * (-15 + 6 * x));
}

export function springLift(f, [start, lower, seated] = [50, 110, 139]) {
  // Unit step response of an underdamped spring. The final small residual
  // decays into a stationary hold before we ease it down into the bed.
  const t = Math.max(0, f - start);
  const response = 1 - Math.exp(-0.16 * t) *
    (Math.cos(0.15 * t) + (0.16 / 0.15) * Math.sin(0.15 * t));
  return lerp(response, 1, smoother(25, 42, t)) * (1 - smoother(lower, seated, f));
}

// Project the elevated plane onto the measured parent through the eye.
// Both planes are parallel. The result is a scale and offset per axis,
// independent of viewport aspect. Include pivot scaling and ray compensation.
function pointerProjection(cfg, meta, ev) {
  const { mv, panelTransform, liftedZ } = computeShotMatrices(cfg, meta, ev);
  const eye = mat4TransformPoint(mat4Invert(mv), [0, 0, 0]);
  const ratio = eye[2] / (eye[2] - liftedZ);
  if (!(ratio > 0 && Number.isFinite(ratio))) throw new RangeError('Invalid pointer projection');
  const { stageWidth, stageHeight } = CAMERA_DEFAULTS;
  const axis = (i, span) => {
    const scale = ratio * panelTransform[i * 5];
    const translate = ratio * panelTransform[12 + i] + (1 - ratio) * eye[i];
    return { scale, offset: (1 - scale) * 0.5 + translate / span };
  };
  return [axis(0, stageWidth), axis(1, -stageHeight)];
}

// The full sprite includes the shadow. Constrain the cubic's control polygon
// before sampling, so its convex hull stays safe even between reference frames.
function pointerPose(cfg, meta, ev) {
  const path = cfg.pointer;
  if (!path) return null;
  const target = meta?.heroSharpRects?.control;
  const win = meta?.windowRect;
  const { width, height } = meta?.stage || {};
  if (!win || ![win.x, win.y, win.w, win.h].every(Number.isFinite) ||
      win.x < 0 || win.y < 0 || win.x + win.w > 1.000001 || win.y + win.h > 1.000001) {
    throw new Error('Pointer requires normalized meta.windowRect');
  }
  if (!(width > 0 && height > 0 && target?.w > 0 && target?.h > 0)) {
    throw new Error('Pointer requires stage dimensions and heroSharpRects.control');
  }
  const { f, press } = ev;
  const projection = target.plane === 'elevated' && !cfg.persistentPlate
    ? pointerProjection(cfg, meta, ev) : null;
  const trigger = path.trigger && cfg.modal && meta.triggerRect;
  const approach = path.approach ?? [trigger ? cfg.modal.trigger[2] : 8, 46];
  const pressBeats = path.press ?? [50, 56, 57, 63];
  const exitBeats = path.exit ?? [63, 95];
  const isExit = f > exitBeats[0];
  const t = isExit ? smoother(exitBeats[0], exitBeats[1], f) : smoother(approach[0], approach[1], f);
  const from = path.from ?? [[100, 86], [74, 24], [32, 34]];
  const to = path.to ?? [[24, 32], [84, 60], [124, 110]];
  const points = isExit ? [[0, 0], ...to] : [...from, [0, 0]];
  if (points.length !== 4 || points.some(p => !Number.isFinite(p?.[0]) || !Number.isFinite(p?.[1]))) {
    throw new Error('Each pointer segment needs three finite control points');
  }
  const weights = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
  const scale = 1 - 0.08 * Math.max(press,trigger ? ev.modal.press : 0);
  const density = (path.size ?? 1.34) * scale;
  // Leave a small rounding allowance for the GPU's single-precision matrices.
  const inset = Math.max(8, path.insetPx ?? 8) + 0.01;
  const axis = (i, key, size, span) => {
    const { scale: k, offset } = projection?.[i] ?? { scale: 1, offset: 0 };
    const min = win[key] + inset / span;
    const max = win[key] + win[size] - inset / span;
    const hot = POINTER_HOT[i] * density / span;
    const extent = POINTER_SIZE * density / span;
    const lo = Math.max(min, (min - offset) / k) + hot;
    const hi = Math.min(max, (max - offset) / k) - extent + hot;
    if (!(hi >= lo)) throw new RangeError('Pointer does not fit inside meta.windowRect');
    const aim = target[key] + target[size] * (path.hotspot?.[i] ?? 0.5);
    const uv = points.reduce((v, p, j) =>
      v + weights[j] * Math.max(lo, Math.min(hi, aim + p[i] / span)), 0);
    const over = trigger && f <= cfg.modal.enter[1] ? trigger : target;
    const edge = Math.min(uv - over[key], over[key] + over[size] - uv) * span;
    return { uv, edge, start: uv - hot, extent, projected: (uv - hot) * k + offset, length: extent * k };
  };
  const x = axis(0, 'x', 'w', width);
  const y = axis(1, 'y', 'h', height);
  const fadeIn = path.fadeIn ?? (path.approach ? [approach[0] + 1, Math.min(approach[1], approach[0] + 13)] : [9, 21]);
  const defaultFadeOut = (() => {
    if (!path.exit) return [78, 93];
    const start = Math.max(pressBeats[3], Math.round(exitBeats[0] + (exitBeats[1] - exitBeats[0]) * 0.47));
    const end = Math.min(143, Math.max(start + 1, exitBeats[1] - 2));
    return [start, end];
  })();
  const fadeOut = path.fadeOut ?? defaultFadeOut;
  return {
    uv: [x.uv, y.uv],
    rect: { x: x.start, y: y.start, w: x.extent, h: y.extent },
    bounds: { x: x.projected, y: y.projected, w: x.length, h: y.length },
    alpha: (trigger ? smoother(0,cfg.modal.trigger[0],f) : smoother(fadeIn[0],fadeIn[1],f)) *
      (1-smoother(...fadeOut,f)),
    // A cursor is a discrete app state. Crossfading two silhouettes leaves a
    // double tip on a slow landing, especially at high export frame rates.
    hand: Number(path.cursor === 'hand' || (path.cursor !== 'arrow' && Math.min(x.edge, y.edge) >= 0)),
    scale,
  };
}

// Two beats define a discrete interval. Four define attack, hold and release.
function envelope(f, beats, constantRate = false) {
  const [a, b, c, d] = beats;
  if (beats.length === 2) return Number(f >= a && f < b);
  const ramp = (lo, hi) => hi === lo ? Number(f >= hi)
    : constantRate ? clamp01((f - lo) / (hi - lo)) : smoother(lo, hi, f);
  return ramp(a, b) * (1 - ramp(c, d));
}

// A movie can recompose a measured stage without changing the study or the
// visitor's constrained controls. Each seek supplies a complete, fresh pose.
const lensRanges = {
  tiltRxDeg: [-85, 85], tableSpinDeg: [-180, 180], camRollDeg: [-180, 180],
  centerX: [0, 1], centerY: [0, 1], zoom: [.5, 5], keyLight: [0, 1],
  aperture: [0, 8], focusRowAlign: [0, 1], elevatedZ: [0, .35], shine: [0, 1],
  focusX: [0, 1], focusY: [0, 1], focusLift: [0, 1],
};

export function validateMovieLens(lens) {
  if (!lens || typeof lens !== 'object' || Array.isArray(lens) || !Object.keys(lens).length)
    throw new TypeError('Expected a nonempty movie lens');
  for (const [key, value] of Object.entries(lens)) {
    if (!Object.hasOwn(lensRanges, key) || !Number.isFinite(value) ||
        value < lensRanges[key][0] || value > lensRanges[key][1])
      throw new RangeError('Invalid movie lens: ' + key);
  }
  for (const name of ['center', 'focus']) {
    if (Object.hasOwn(lens, name + 'X') !== Object.hasOwn(lens, name + 'Y'))
      throw new RangeError('Supply both coordinates for ' + name);
  }
  if (Object.hasOwn(lens, 'focusLift') && !Object.hasOwn(lens, 'focusX'))
    throw new RangeError('Focus height needs a focus point');
}

// Resolve the authored lens, live controls and optional study ramps before
// evaluating any geometry. Every consumer sees this same camera at a seek.
export function resolveLens(base, frame, state = {}) {
  const take = state.movieLens;
  if (take) {
    const {tiltRxDeg, tableSpinDeg, camRollDeg, centerX, centerY, focusX, focusY,
      focusLift, shine, ...values} = take;
    const camera = getShotCamera(base);
    base = {...base, ...values, camera: {
      tiltRxDeg: tiltRxDeg ?? camera.tiltRxDeg,
      tableSpinDeg: tableSpinDeg ?? camera.tableSpinDeg,
      camRollDeg: camRollDeg ?? camera.camRollDeg,
    }};
    if (centerX != null) base.cameraCenterUV = [centerX, centerY];
    if (focusX != null) base.movieFocus = {uv: [focusX, focusY], lift: focusLift ?? 0};
    if (shine != null && base.emphasis?.mode === 'text-sweep')
      base.emphasis = {...base.emphasis, strength: shine};
  }
  const lesson = state.lesson && base.lesson;
  const controls = state.controls ?? {};
  const ramp = key => lesson?.[key] ? envelope(frame,lesson[key]) : 1;
  const angle = state.straight ? 0 : controls.angle ?? ramp('angle');
  const iris = state.straight ? 0 : controls.aperture != null ? 1 : ramp('iris');
  const aperture = (controls.aperture ?? base.aperture ?? DEFAULT_APERTURE)*iris;
  const panelAperture = base.panelAperture == null ? aperture :
    base.panelAperture*aperture/Math.max(.001,base.aperture ?? DEFAULT_APERTURE);
  const camera = getShotCamera(base);
  for (const axis of Object.keys(camera)) camera[axis] = angle === 0 ? 0 : camera[axis]*angle;
  const requested = controls.zoom ?? base.zoom ?? 2.48;
  let zoomLimit = 5;
  if (state.zoomLimits) {
    const p = angle*(state.zoomLimits.length-1);
    zoomLimit = Math.max(.5,Math.floor(1e-7+100*lerp(state.zoomLimits[Math.floor(p)],
      state.zoomLimits[Math.ceil(p)],p%1))/100);
  }
  // The authored lens has its own strict checks. Only a visitor's
  // reframing uses the conservative margin of the interactive controls.
  const reframed = state.straight || controls.angle != null || controls.zoom != null;
  const zoom = reframed && take?.zoom == null ? Math.min(requested,zoomLimit) : requested;
  return {...base,camera,angle,aperture,panelAperture,zoom,zoomLimit:Math.max(zoom,zoomLimit),
    keyLight:state.straight ? 0 : base.keyLight ?? 0,
    ...(base.emphasis?.mode==='text-sweep' && {emphasis:{...SHINE_DEFAULTS,...base.emphasis,
      strength:state.straight ? 0 : controls.shine ?? base.emphasis.strength ?? SHINE_DEFAULTS.strength}}),
    focusRowAlign:controls.focusRowAlign ?? base.focusRowAlign ?? 0,
    elevatedZ:state.straight ? 0 : controls.elevatedZ ?? elevatedZ(base)};
}

// One clock covers the whole shaped run. At either end the lamp has
// cleared the letters. Their resting exposure stays fixed across the pass.
export function textSweepPose(frame, emphasis) {
  if (emphasis?.mode !== 'text-sweep') return null;
  const [start, full, release, off] = emphasis.beats;
  return {
    progress: lerp(clamp01((frame-start)/(full-start)),smoothstep(start,full,frame),.32),
    alpha: frame < start || frame >= off ? 0 : 1 - smoothstep(release, off, frame),
  };
}

function sequenceFor(cfg, id) {
  return cfg.sequences && Object.hasOwn(cfg.sequences, id) ? cfg.sequences[id] : {};
}

// Both actions are native full-window stills. The first remains on the face
// through dismissal. The second's on/off beats start the background change
// and the return to the opening, respectively. All samples are seekable.
function modalPose(f, cfg, actions) {
  const { trigger, enter, exit, scale, offsetY } = cfg.modal;
  const [selection, result] = actions;
  const [highlight] = sequenceFor(cfg, selection?.id).alpha ?? [enter[1]];
  const [commit, back] = sequenceFor(cfg, result?.id).alpha ?? exit;
  const enterMix = smoothstep(...enter, f);
  const exitMix = smoothstep(...exit, f);
  const rest = (1 - enterMix) ** 2 + exitMix ** 2;
  const alpha = 1 - rest;
  const returnProgress = smoother(back, CHOREOGRAPHY.totalFrames - 1, f);
  return {
    press: envelope(f, trigger), alpha,
    scale: lerp(1, scale, rest), offsetY: offsetY * rest,
    dim: alpha, shadow: alpha,
    // The action beat is the first exposed frame, including at integer seeks.
    highlight: smoothstep(highlight - 1, highlight + 3, f),
    // Mutually exclusive states, such as a label changing width, should
    // replace each other behind the closing face without ghost letters.
    commit: cfg.modal.commit === 'cut' ? Number(f >= commit && f < back)
      : smoothstep(commit - 1, exit[1], f) * (1 - returnProgress),
    returnProgress,
  };
}

// A crop can be scrubbed through a reversible envelope, or clocked by
// its native sample interval. Periodic crops interpolate across the seam.
function actionPose(action, sequence, f) {
  const { id, files } = action;
  const last = files.length - 1;
  if (last < 0) throw new Error('Empty action sequence: ' + id);
  const range = sequence.alpha ?? [60, 114];
  // An equal pair requests a hard cut until the opening pose returns.
  const alpha = range.length === 2 && range[0] === range[1]
    ? Number(f >= range[0] && f < CHOREOGRAPHY.totalFrames - 1)
    : envelope(f, range);
  let index = 0;
  if (sequence.beats) {
    index = last * envelope(f, sequence.beats, sequence.constantRate);
  } else if (last > 0) {
    const clock = sequence.rewind && f > sequence.rewind[0]
      ? lerp(sequence.rewind[0],sequence.startFrame ?? 58,smoother(...sequence.rewind,f)) : f;
    const elapsed = Math.max(0, clock - (sequence.startFrame ?? 58)) * 1000 / CHOREOGRAPHY.fpsRef;
    const interval = action.intervalMs ?? 1000 / CHOREOGRAPHY.fpsRef;
    const period = sequence.periodMs;
    const end = action.timesMs?.[last] ?? last * interval;
    if (!(interval > 0) || (period && period < end)) throw new RangeError('Invalid action timing: ' + id);
    const time = period ? elapsed % period : elapsed;
    if (period && time >= end) index = last + (time - end) / (period - end);
    else if (action.timesMs) {
      const times = action.timesMs;
      while (index < last && time >= times[index + 1]) index++;
      if (index < last) index += (time - times[index]) / (times[index + 1] - times[index]);
    } else index = clamp01(time / end) * last;
  }
  return { id, index, alpha };
}

function canvasPose(f, motion = {}) {
  const end = CHOREOGRAPHY.totalFrames - 1;
  const sample = f >= end ? 0 : f;
  const phase = sample / end;
  const sweep = Math.sin(Math.PI * phase) ** 2;
  return {
    f: sample, phase, elapsed: sample / CHOREOGRAPHY.fpsRef,
    yaw: (motion.yaw ?? 0) * sweep, pitch: (motion.pitch ?? 0) * sweep,
  };
}

export function evaluateTimeline(frame, shotCfg, meta) {
  const total = CHOREOGRAPHY.totalFrames;
  const f = ((Number(frame) % total) + total) % total;
  const phase = f / total;
  const { name: cameraMove, beats, travel } = shotCfg.move ?? DEFAULT_MOVE;
  const track = envelope(f, beats);
  const driftXY = [travel[0] * track, travel[1] * track];
  const dollyZ = travel[2] * track;

  const native = shotCfg.persistentPlate;
  const lift = shotCfg.surfaceLift;
  const reveal = native ? 1 : lift ? springLift(f, shotCfg.liftBeats)
    : easeEnter(clamp01((f - 18) / 32)) * (1 - easeReturn(clamp01((f - 116) / 25)));
  const z = elevatedZ(shotCfg);
  const focusOnElevated = native || (lift && z===0) ? 0 : clamp01(reveal);
  const liftedZ = native ? 0 : lift ? z * reveal : lerp(0.012, z, reveal);
  const panelAlpha = native ? 0 : lift ? 1 : smoothstep(0, 0.42, reveal);
  const shadowAlpha = native ? 0 : lift ? focusOnElevated : smoothstep(0.05, 0.65, reveal);
  const interactive = shotCfg.press ?? Boolean(shotCfg.pointer || meta?.controlPress);
  const press = interactive ? envelope(f, shotCfg.pointer?.press ?? [50, 56, 57, 63]) : 0;
  const actions = (meta?.actions ?? []).map(action => actionPose(action, sequenceFor(shotCfg, action.id), f));
  const commit = shotCfg.commit ?? {};
  let commitProgress = (commit.returnFade != null && commit.beats?.length === 2)
    ? Number(f >= commit.beats[0]) * (1 - smoother(commit.beats[1], commit.beats[1] + commit.returnFade, f))
    : envelope(f, commit.beats ?? [60, 114]);
  if (commit.action != null) {
    const source = actions.find(action => action.id === commit.action);
    if (!source) throw new Error('Missing commit action: ' + commit.action);
    commitProgress = Number(Math.round(source.index) >= commit.index);
  }
  for (const action of actions) {
    if (sequenceFor(shotCfg, action.id).followCommit) action.alpha = commitProgress;
  }
  const liveCanvas = shotCfg.canvasModule ? canvasPose(f, shotCfg.canvasMotion) : null;
  const textSweep = textSweepPose(f, shotCfg.emphasis);
  const modal = shotCfg.modal ? modalPose(f, shotCfg, actions) : null;
  const glint = textSweep || meta?.ink || shotCfg.reflection === false ? 0 : envelope(f, [32, 43, 53, 65]);

  const anchors = meta?.anchors || {};
  const framing = shotCfg.cameraCenterUV || shotCfg.framingCenterUV || meta?.framingCenterUV || [0.5, 0.5];
  const center = framing.map((v, i) => v + (shotCfg.framingOffsetUV?.[i] ?? 0));
  const start = anchors[shotCfg.focusStart ?? 'establish'];
  const end = shotCfg.focusEnd && anchors[shotCfg.focusEnd];
  const focusTarget = meta?.focusCenterUV || center;
  const focusA = modal ? { uv: rectCenterUV(meta?.triggerRect), plane: 'parent' }
    : { uv: start ? rectCenterUV(start) : framing, plane: shotCfg.focusStartPlane ?? start?.plane ?? 'parent' };
  const focusB = modal && meta?.textRect ? { uv: rectCenterUV(meta.textRect), plane: 'parent' }
    : end ? { uv: rectCenterUV(end), plane: end.plane ?? 'parent' }
    : native ? { uv: focusTarget, plane: 'parent' }
    : { uv: meta?.panelRect ? rectCenterUV(meta.panelRect) : framing, plane: 'elevated' };
  const focusMix = modal ? smoothstep(...shotCfg.modal.enter, f) * (1 - modal.returnProgress)
    : shotCfg.pointer ? envelope(f, [6, 48, 116, 141])
    : lift ? envelope(f, [14, 50, 116, 141]) : reveal;

  const ev = {
    f, phase, tNorm: phase, beatLabel: getBeatLabel(f),
    reveal, focusOnElevated, liftedZ, panelAlpha, shadowAlpha,
    press, glint, glintPosition: smoother(31, 65, f),
    commitProgress, focusA, focusB, focusMix,
    beacon: shotCfg.emphasis?.mode === 'beacon' && shotCfg.emphasis.beats
      ? envelope(f,shotCfg.emphasis.beats) : 1,
    driftXY, dollyZ, track, cameraMove, actions, liveCanvas, textSweep,
    ...(modal && { modal }),
    canvasFrame: liveCanvas?.f ?? null,
  };
  if (shotCfg.focusTrack) {
    const track = shotCfg.focusTrack;
    const next = track.findIndex(([beat]) => beat > f);
    const left = next < 0 ? track.at(-1) : track[Math.max(0,next-1)];
    const right = next < 0 ? left : track[next];
    const focus = ([,name]) => {
      const anchor = anchors[name];
      if (!anchor) throw new Error('Missing focus anchor: ' + name);
      return {uv:rectCenterUV(anchor),plane:anchor.plane ?? 'parent'};
    };
    ev.focusA = focus(left);
    ev.focusB = focus(right);
    ev.focusMix = left === right ? 0 : smoother(left[0],right[0],f);
  }
  if (shotCfg.movieFocus) {
    const {uv, lift} = shotCfg.movieFocus;
    ev.focusA = {uv, plane: 'parent'};
    ev.focusB = {uv, plane: 'elevated'};
    ev.focusMix = lift;
  }
  ev.cursor = pointerPose(shotCfg, meta, ev);
  return ev;
}

// ---- GLSL Shaders (WebGL2 GLSL ES 3.00) ----
const OKLAB_GLSL = `
vec3 decodeSrgb(vec3 c) {
  vec3 cc = max(c, vec3(0.0));
  return mix(cc / 12.92, pow(cc * (1.0 / 1.055) + vec3(0.055 / 1.055), vec3(2.4)), step(vec3(0.04045), cc));
}
vec3 encodeSrgb(vec3 c) {
  vec3 cc = max(c, vec3(0.0));
  return mix(cc * 12.92, 1.055 * pow(cc, vec3(1.0 / 2.4)) - vec3(0.055), step(vec3(0.0031308), cc));
}
vec3 rgbLightToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}
vec3 oklabToRgbLight(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}
vec3 paint(vec3 lab) {
  return clamp(encodeSrgb(oklabToRgbLight(lab)), 0.0, 1.0);
}
`;

const PASS1_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;

uniform mat4 uMVP;
uniform mat4 uMV;
uniform vec4 uLocalRect;
uniform float uZ;
uniform highp int uMode;
uniform float uOverscan;
uniform vec2 uMotion;
uniform vec2 uPanelSizePx;
uniform float uWallDepth;
uniform float uPanelRadiusPx;

out vec2 vUv;
out vec2 vStageUv;
out vec2 vStageLocal;
out float vCamZ;
out float vCamZSlopeX;
out vec3 vWall;

void main() {
  vWall = vec3(0.0);
  if (uMode == 10) {
    // A small ruler in an XZ plane. The bottom is on the bed and
    // the top travels with the plate, including its parallax correction.
    vUv = vec2(aPos.x, aPos.y*1.12-.06);
    vec2 p = uLocalRect.xy + vec2(vUv.x*uLocalRect.z,0.0) + uMotion*vUv.y;
    vec4 pos = vec4(p, vUv.y*uZ, 1.0);
    vStageLocal = p;
    vStageUv = vec2(p.x/3.0+.5,.5-p.y/2.0);
    vCamZ = -(uMV*pos).z;
    vCamZSlopeX = -uMV[0][2];
    gl_Position = uMVP*pos;
    return;
  }
  if (uMode == 9) {
    // A closed, rounded prism with a true depth buffer. Every corner has
    // 20 arc segments followed by a tangent connecting the next corner.
    int index = (gl_VertexID/2) % 84;
    int quadrant = index/21;
    float u = float(index % 21)/20.0;
    float angle = (float(quadrant)+u)*1.5707963268;
    vec2 normal = vec2(cos(angle),sin(angle));
    vec2 signXY = vec2(quadrant==0 || quadrant==3 ? 1.0 : -1.0, quadrant<2 ? 1.0 : -1.0);
    vec2 radius = uLocalRect.zw * max(0.1,uPanelRadiusPx)/uPanelSizePx;
    vec2 p = uLocalRect.xy + uLocalRect.zw*0.5 +
      signXY*(0.5*uLocalRect.zw-radius) + radius*normal;
    // Pad the bottom silhouette so the fragment can integrate fractional
    // coverage. Keep the bottom plane above the original footprint.
    float foot = max(-.12,1.0-uZ/max(uWallDepth,.000001));
    float h = mix(foot,1.0,float(gl_VertexID % 2));
    vec4 point = vec4(p,uZ-uWallDepth*(1.0-h),1.0);
    vWall = vec3(normal,h);
    vUv = (p-uLocalRect.xy)/uLocalRect.zw;
    vUv.y = 1.0-vUv.y;
    vCamZ = -(uMV*point).z;
    vCamZSlopeX = -uMV[0][2];
    vStageLocal=p;
    vStageUv=vec2(p.x/3.0+0.5,0.5-p.y/2.0);
    gl_Position=uMVP*point;
    return;
  }
  // Give edge fragments room for analytic pixel coverage even where the
  // exact capture crop ends on a fully opaque horizontal or vertical edge.
  vec2 pad = uMode == 2 ? 2.0 / uPanelSizePx : vec2(uMode == 0 ? uOverscan : 0.0);
  vec2 p = uLocalRect.xy + (aPos + pad * (2.0 * aPos - 1.0)) * uLocalRect.zw;
  vec4 mvPos = uMV * vec4(p, uZ, 1.0);
  vCamZ = -mvPos.z;
  vCamZSlopeX = -uMV[0][2];
  vStageLocal = p;
  vUv = aUv + pad * (2.0 * aUv - 1.0);
  vStageUv = vec2(p.x / 3.0 + 0.5, 0.5 - p.y / 2.0);
  gl_Position = uMVP * vec4(p, uZ, 1.0);
}
`;

const SHEEN_GLSL = `
uniform sampler2D uMatte;
uniform vec4 uMatteRect;
uniform vec4 uTextRect;
uniform vec3 uTextSweep; // progress, opacity, elevated plane
uniform vec4 uSheen; // slope, width, strength, softness
uniform vec3 uTextPaper;
uniform vec3 uTextInk;

// One oblique softbox travels through the measured strokes. Reserve
// headroom on bright lettering at rest so that the first word does not
// dim when the light starts and the last one does not flash on release.
vec3 surfaceEmphasis(vec3 col) {
  if ((uMode == 2) != (uTextSweep.z > 0.5) || uSheen.z <= 0.0) return col;
  vec2 p = (vStageUv-uTextRect.xy)/uTextRect.zw;
  if (any(greaterThan(abs(p-.5),vec2(.5)))) return col;
  vec3 stroke = uTextInk-uTextPaper;
  float coverage = clamp(dot(col-uTextPaper,stroke)/max(.0001,dot(stroke,stroke)),0.0,1.0);
  if (uMatteRect.z > 0.0) {
    vec2 uv = (vStageUv-uMatteRect.xy)/uMatteRect.zw;
    if (any(lessThan(uv,vec2(0))) || any(greaterThanEqual(uv,vec2(1)))) return col;
    coverage = min(coverage,texelFetch(uMatte,ivec2(uv*vec2(textureSize(uMatte,0))),0).r);
    if (coverage == 0.0) return col;
  } else if (coverage <= .025) return col;
  float t = uTextSweep.x;
  float gate = smoothstep(0.0,.12,t)*(1.0-smoothstep(.88,1.0,t));
  float amount = uTextSweep.y*gate;
  vec2 size = uTextRect.zw*uStagePx;
  float x = p.x+uSheen.x*(p.y-.5)*size.y/size.x;
  // The two shoulders and the highlight travel together. The light
  // starts clear of the first stem and exits beyond the last one.
  float overshoot = uSheen.y*.53+abs(uSheen.x)*.5*size.y/size.x;
  float distance = abs(x-mix(-overshoot,1.0+overshoot,t))/uSheen.y;
  float core = exp(-distance*distance*17.0);
  float wash = 1.0-smoothstep(.30*(1.0-uSheen.w),.48+.4*uSheen.w,distance);
  float key = (.51*core+.49*wash)*amount;
  vec3 lab = rgbLightToOklab(decodeSrgb(uTextInk));
  float background = rgbLightToOklab(decodeSrgb(uTextPaper)).x;
  float resting = lab.x;
  float headroom = smoothstep(.76,.97,resting)*smoothstep(.33,.64,resting-background);
  float base = resting-.175*headroom;
  float peak = resting>background ? min(1.03,resting+.32)
    : max(resting,min(background-.36,resting+.31));
  // Move only L at the sampled pixel, including partially covered edges.
  // Shorten the move to stay inside sRGB instead of clipping one channel.
  float delta = coverage*uSheen.z*(mix(base,peak,key)-resting);
  if (abs(delta)<.000001) return col;
  vec3 origin = rgbLightToOklab(decodeSrgb(col));
  float lo=0.0, hi=1.0;
  for(int i=0;i<9;i++){
    float t=i==0 ? 1.0 : (lo+hi)*.5;
    vec3 rgb=oklabToRgbLight(origin+vec3(t*delta,0,0));
    if(all(greaterThanEqual(rgb,vec3(-.000001))) && all(lessThanEqual(rgb,vec3(1.000001)))){
      if(i==0)return encodeSrgb(rgb);
      lo=t;
    }else hi=t;
  }
  return paint(origin+vec3(lo*delta,0,0));
}
`;

// Expose the production shader for a 1:1 source-pixel pass without optics.
export const proofShader = OKLAB_GLSL + SHEEN_GLSL;

const pass1Frag = (sweep, modal) => `#version 300 es
${sweep ? '#define TEXT_SWEEP' : ''}
${modal ? '#define MODAL' : ''}
precision highp float;
precision highp sampler2D;

in vec2 vUv;
in vec2 vStageUv;
in vec2 vStageLocal;
in float vCamZ;
in float vCamZSlopeX;
in vec3 vWall;

uniform highp int uMode;
uniform int uIsLight;
uniform vec4 uControl;
uniform vec4 uPressRect;
uniform vec4 uAccentA;
uniform vec4 uAccentB;
uniform vec4 uCommitRect;
uniform vec4 uEmission;
uniform int uInkCount;
uniform vec4 uInkRect[4];
uniform vec4 uInkSamples[4];
uniform float uInkRadius[4];
uniform vec3 uPaper;
uniform vec2 uMotion;
uniform sampler2D uNextPlate;
uniform float uPlateMix;
uniform bool uPressTexture;
uniform vec2 uSampleMix;
uniform float uSplitOffset;
uniform vec3 uLight; // rim position, accent sweep, settle breath
uniform vec2 uControlLight;
uniform float uControlRadius;
uniform vec2 uStagePx;
uniform vec4 uBed;
uniform float uLift;
uniform float uHeightPx;
uniform float uRecessPx;
uniform vec2 uWallSampleUV;
uniform sampler2D uPigment;
uniform float uBedRadius;
uniform vec2 uFaceInset;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform float uAlpha;
uniform float uCommitMix;
uniform float uPanelRadiusPx;
uniform vec2 uPanelSizePx;
uniform float uFocusCamZ;
uniform float uFocusRowAlign;
uniform float uFocusLocalX;
uniform float uLayerDepthBias;
uniform float uAperture;
uniform float uFocusKnee;
uniform float uRimTop;
uniform float uRimLeft;
uniform float uRimBottomDark;


layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

${OKLAB_GLSL}

float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Integrate the actual two-tone coverage over an eight-texel footprint.
// Pair adjacent weights in hardware. Filtering before resampling keeps the
// enlarged contours steady when an antialiased line travels across a pixel.
void inkKernel(float offset, float k, out vec4 position, out vec4 weight) {
  vec4 a = vec4(-3.0,-1.0,1.0,3.0)-offset;
  vec4 b = a + 1.0;
  vec4 lo = exp(-a*a*k);
  vec4 hi = exp(-b*b*k);
  weight = lo + hi;
  position = a + hi / weight;
  weight /= dot(weight,vec4(1.0));
}

vec3 resolveInk(sampler2D plate, vec2 uv, vec3 source) {
  if (uInkCount == 0) return source;
  vec2 dim = vec2(textureSize(plate,0));
  vec2 q = uv * dim - 0.5;
  float footprint = max(length(dFdx(q)),length(dFdy(q)));
  if (footprint>=1.0) return source;
  int n = -1;
  for(int i=0; i<4; i++){
    if (i>=uInkCount) break;
    vec4 r = uInkRect[i];
    if (all(greaterThanEqual(uv,r.xy)) && all(lessThan(uv,r.xy+r.zw))) n=i;
  }
  if (n<0) return source;
  vec3 ground = textureLod(plate,uInkSamples[n].xy,0.0).rgb;
  vec3 stroke = textureLod(plate,uInkSamples[n].zw,0.0).rgb - ground;
  float energy = dot(stroke,stroke);
  if (energy < 0.02) return source;
  // Don't paint through a selection boundary, a second hue or a caret.
  float scalar = clamp(dot(source-ground,stroke)/energy,0.0,1.0);
  // Tiny changes in paper luminance are native detail. Substituting the
  // sampled ground over them makes a faint rectangle around the lettering.
  float confidence = smoothstep(.012,.075,scalar) *
    (1.0-smoothstep(0.04,0.11,length(source-ground-stroke*scalar)));
  if (confidence <= 0.0) return source;
  float radius = uInkRadius[n], k = 0.5/(radius*radius);
  vec4 x, y, wx, wy;
  inkKernel(fract(q.x),k,x,wx);
  inkKernel(fract(q.y),k,y,wy);
  vec3 sampleInk = vec3(0);
  for (int i=0; i<4; i++) for (int j=0; j<4; j++) {
    sampleInk += textureLod(plate,uv+vec2(x[i],y[j])/dim,0.0).rgb*wx[i]*wy[j];
  }
  float coverage = dot(sampleInk-ground,stroke)/energy;
  float aa = clamp(0.032 + footprint * 0.24 + max(0.0,1.0-radius)*0.32, 0.04, 0.45);
  vec3 resolved = ground + stroke * smoothstep(0.5-aa,0.5+aa,coverage);
  return mix(source,resolved,confidence*(1.0-smoothstep(0.60,1.0,footprint)));
}

float measuredEmission(vec3 source) {
  if (uEmission.z <= 0.0 || any(lessThan(vStageUv,uEmission.xy)) ||
      any(greaterThan(vStageUv,uEmission.xy+uEmission.zw))) return 0.0;
  float light = max(source.r,max(source.g,source.b));
  float chroma = light-min(source.r,min(source.g,source.b));
  return smoothstep(0.36,0.72,light)*smoothstep(0.12,0.45,chroma);
}

#ifdef MODAL
uniform vec4 uModalRect;
uniform vec4 uTriggerRect;
uniform vec4 uWindowRect;
uniform vec4 uModalPose; // scale, offset in points, opacity, radius
uniform vec3 uModalMix; // trigger pressure, highlight, result
uniform sampler2D uHighlight;
uniform sampler2D uResult;

vec3 modalPlate() {
  vec2 halfTrigger = 0.5 * uTriggerRect.zw * uStagePx;
  vec2 p = (vUv - uTriggerRect.xy) * uStagePx - halfTrigger;
  float edge = sdRoundRect(p, halfTrigger, min(8.0, halfTrigger.y));
  float press = uModalMix.x * (1.0 - smoothstep(0.0, 3.0, edge));
  vec2 uv = vUv + (p * vec2(0.047, 0.064) - vec2(0.0, 0.8)) * press / uStagePx;
  float alpha = uModalPose.z;
  float result = uModalMix.z;
  // At a layout change, defocus the two backgrounds through the overlap.
  // The moving face and the settled native frames retain full resolution.
  vec2 center = uModalRect.xy + 0.5 * uModalRect.zw;
  vec2 halfSize = 0.5 * uModalRect.zw * uStagePx;
  vec2 local = (vUv - center) * uStagePx;
  vec2 q = (local - vec2(0.0, uModalPose.y)) / uModalPose.x;
  float radius = uModalPose.w;
  float d = sdRoundRect(q, halfSize, radius);
  float aa = max(0.65, fwidth(d));
  float blur = 17.0 * result * (1.0 - result);
  float glass = (1.0 - smoothstep(-4.0, 3.0, d)) * smoothstep(0.0, 0.35, alpha);
  float underBlur = mix(blur, 5.0, glass);
  vec3 base = texture(uTexA, uv, underBlur).rgb;
  base = mix(resolveInk(uTexA,uv,base),base,smoothstep(0.0,1.0,underBlur));
  if (press > 0.0) {
    vec3 lab = rgbLightToOklab(decodeSrgb(base));
    lab.x += (uIsLight == 1 ? -0.085 : 0.105) * press * (1.0 - smoothstep(-1.5, 0.0, edge));
    base = paint(lab);
  }
  vec2 windowUV = (vUv - uWindowRect.xy) / uWindowRect.zw;
  if (any(lessThan(windowUV, vec2(0.0))) || any(greaterThan(windowUV, vec2(1.0)))) return base;
  vec4 target = texture(uResult, windowUV, underBlur);
  target.rgb = mix(resolveInk(uResult,windowUV,target.rgb),target.rgb,smoothstep(0.0,1.0,underBlur));
  vec3 under = mix(base, target.rgb + base * (1.0 - target.a), result);
  if (alpha <= 0.0) return under;

  vec2 faceUV = center + q / uStagePx;
  vec2 hitUV = (faceUV - uWindowRect.xy) / uWindowRect.zw;
  vec3 face = mix(resolveInk(uTexB,faceUV,texture(uTexB, faceUV).rgb),
    resolveInk(uHighlight,hitUV,texture(uHighlight,hitUV).rgb),uModalMix.y);

  // Only the exterior of the unshifted capture can supply background.
  // Reconstruct the newly exposed strip from the clean plate, never from
  // a second copy of the face. Let the actual native shadow take over at rest.
  float outer = sdRoundRect(local, halfSize, radius);
  float shadowD = sdRoundRect(q - vec2(0.0, 13.0), halfSize, radius);
  float shadow = 0.30 * (1.0 - smoothstep(-16.0, 46.0, shadowD))
               + 0.10 * (1.0 - smoothstep(-2.0, 7.0, d));
  vec3 dim = mix(under, vec3(uIsLight == 1 ? 0.88 : 0.0), 0.40);
  vec3 backing = dim * (1.0 - shadow * (uIsLight == 1 ? 0.46 : 1.0));
  float exterior = smoothstep(aa, aa + 5.0, outer) * (1.0 - result);
  backing = mix(backing, texture(uTexB, vUv, blur).rgb, exterior);
  vec3 layer = mix(backing, face, 1.0 - smoothstep(-aa, aa, d));
  // Preserve the captured antialiasing and border once motion has settled.
  layer = mix(layer, face, smoothstep(0.965, 1.0, alpha));
  return mix(under, layer, alpha);
}
#endif

#ifdef TEXT_SWEEP
${SHEEN_GLSL}
#else
// A grazing key travels across the rounded bevel. The broad face and
// near-tangent rim share one reflection, with a Schlick falloff at the edge.
float reflection(vec4 rect, float radius, float phase) {
  if (rect.z <= 0.0) return 0.0;
  vec2 halfSize = rect.zw * uStagePx * 0.5;
  vec2 p = (vStageUv - rect.xy) * uStagePx - halfSize;
  if (any(greaterThan(abs(p), halfSize))) return 0.0;
  float d = sdRoundRect(p, halfSize, min(radius, min(halfSize.x, halfSize.y)));
  float edge = 1.0 - smoothstep(0.0, 2.2, abs(d + 0.85));
  float fresnel = 0.04 + 0.96 * pow(edge, 5.0);
  float x = (p.x + p.y * 0.55) / halfSize.x - mix(-1.5, 1.5, phase);
  return exp(-x*x / 0.17) * (0.06 + 0.39 * fresnel) * (1.0 - smoothstep(-0.7, 0.0, d));
}

vec3 surfaceEmphasis(vec3 col) {
  float amount = uControlLight.x * reflection(uControl, uControlRadius, uControlLight.y);
  amount += uLight.y * (reflection(uAccentA, 9.0, uLight.x) +
                 0.55 * reflection(uAccentB, 12.0, uLight.x));
  if (amount <= 0.0) return col;
  vec3 lab = rgbLightToOklab(decodeSrgb(col));
  lab.x += amount * (1.0 - lab.x);
  return paint(lab);
}

#endif

// A local blue return surrounding the committed area.
// Preserve the captured glyphs and the lifted card's actual recessed bed.
vec3 pulse(vec3 col, vec4 rect, float strength) {
  if (rect.z <= 0.0 || strength <= 0.0) return col;
  vec2 p = (vStageUv - rect.xy) / rect.zw - 0.5;
  float weight = strength * exp(-dot(p,p) * 4.5);
  if (weight < 0.001) return col;
  vec3 lab = rgbLightToOklab(decodeSrgb(col));
  lab.x += (uIsLight == 0 ? 0.054 : -0.018) * weight;
  lab.yz += weight * vec2(-0.010, -0.035);
  return paint(lab);
}

// C² smooth physical camera-space thin-lens CoC roll-off (zero C0 deadzone shelf)
float encodeCoC(float camZ) {
  float diff = camZ - uFocusCamZ;
  float d = abs(diff) * uAperture;
  float coc = (d * d) / (d * d + uFocusKnee * uFocusKnee);
  float signedCoc = (diff >= 0.0 ? 1.0 : -1.0) * clamp(coc, 0.0, 1.0);
  return clamp(signedCoc * 0.5 + 0.5, 0.0, 1.0);
}

void main() {
  if (uMode == 4) {
    // Neutral surround beyond the measured capture.
    vec3 desktopLin = uIsLight == 0
      ? oklabToRgbLight(vec3(0.152, 0.0, 0.0))
      : oklabToRgbLight(vec3(0.928, 0.0, 0.0));
    outColor = vec4(encodeSrgb(desktopLin), 1.0);
    outAux = vec4(0.90, 0.80, 0.0, 1.0);
    return;
  }

  // With uFocusRowAlign == 0.0, effectiveCamZ === vCamZ + uLayerDepthBias.
  float depthBias = uMode == 10 ? uLayerDepthBias * (1.0 - clamp(vUv.y, 0.0, 1.0)) : uLayerDepthBias;
  float effectiveCamZ = ((uFocusRowAlign > 0.0)
    ? (vCamZ - uFocusRowAlign * vCamZSlopeX * (vStageLocal.x - uFocusLocalX))
    : vCamZ) + depthBias;
  float cocEnc = encodeCoC(effectiveCamZ);
  float absCoc = abs(cocEnc - 0.5) * 2.0;

  if (uMode == 10) {
    // Distances in raster pixels for antialiasing. All ten intervals
    // have equal physical height. Perspective and the lens act on each.
    vec2 unit = max(vec2(.000001),sqrt(dFdx(vUv)*dFdx(vUv)+dFdy(vUv)*dFdy(vUv)));
    float scale = max(.45,uPanelSizePx.x);
    float y = abs(vUv.y-.5)-.5;
    float spine = max(abs(vUv.x-.29)/unit.x,y/unit.y)-1.12*scale;
    float mark = max(abs(vUv.y-round(vUv.y))/unit.y,
      (abs(vUv.x-.53)-.436)/unit.x)-.94*scale;
    float index = clamp(round(vUv.y*10.0),1.0,9.0);
    float tickWidth = index==5.0 ? .36 : .16;
    float tick = max(abs(vUv.y-index*.1)/unit.y,
      (abs(vUv.x-.29-tickWidth*.5)-tickWidth*.5)/unit.x)-.8*scale;
    float enough = smoothstep(28.0,75.0,1.0/(unit.y*scale));
    float alpha = (1.0-smoothstep(-.5,.5,min(mark,spine)));
    alpha = max(alpha,enough*(1.0-smoothstep(-.5,.5,tick)));
    alpha *= uAlpha*smoothstep(4.0,32.0,1.0/(unit.y*scale));
    if (alpha<.001) discard;
    vec3 ink = paint(vec3(uIsLight==1 ? .19 : .98,0.0,0.0));
    // A translucent ink still occupies its own plane. Blend the depth
    // by stroke coverage, separately from the density of the pigment.
    outColor = vec4(ink,.73*alpha);
    outAux = vec4(cocEnc,absCoc,0.0,alpha);
    return;
  }

  if (uMode == 9) {
    // Sample just inside the captured perimeter. A narrow polished bevel,
    // a dark foot and a broad grazing return give the edge its thickness.
    // The strip winds inward. A far wall behind the face must never
    // show through the face's antialiased rim.
    if (gl_FrontFacing) discard;
    vec2 normal = normalize(vWall.xy);
    float h = max(0.0,vWall.z);
    float width = max(.0001, fwidth(vWall.z));
    float coverage = smoothstep(-.56*width,.56*width,vWall.z);
    // Ink near the perimeter can streak down a thick side. A measured
    // point on the stock gives every wall the same starting pigment.
    vec2 uv = uWallSampleUV.x < 0.0 ? mix(vUv,vec2(0.5),0.08) : uWallSampleUV;
    vec3 pigment = textureLod(uTexA,uv,0.0).rgb;
    vec3 lab = rgbLightToOklab(decodeSrgb(pigment));
    float side = 0.5+0.5*dot(normal,normalize(vec2(-0.38,-0.93)));
    float key = pow(max(0.0,dot(normal,normalize(vec2(0.65,-0.76)))),18.0);
    float rim = smoothstep(0.69,1.0,h);
    float foot = 1.0-smoothstep(0.0,0.19,h);
    float glint = pow(max(0.0,1.0-abs(h-0.75)*9.0),2.0);
    lab.x *= 0.44+0.29*side+0.07*sqrt(h);
    lab.yz *= 0.74+0.23*side;
    lab.x += 0.18*rim-0.11*foot+0.086*glint;
    lab.x += key*(0.54-0.27*h);
    outColor = vec4(paint(lab),coverage);
    outAux = vec4(cocEnc,absCoc,0.0,coverage);
    return;
  }

  if (uMode == 5) {
    // One current transparent canvas. No temporal accumulation.
    vec4 liveLayer = texture(uTexA, vUv);
    outColor = vec4(liveLayer.rgb / max(0.00001, liveLayer.a), liveLayer.a);
    outAux = vec4(cocEnc, absCoc, 0.0, liveLayer.a);
    return;
  }

  if (uMode == 7 || uMode == 8) {
    // Premultiplied cursor silhouettes and native UI exposures.
    // Both are drawn in stage coordinates before the thin-lens pass.
    // Register two translated states in the moving coordinate system.
    vec2 current = vUv - uMotion*uCommitMix;
    vec2 next = current + uMotion;
    float t = uCommitMix;
    // At the boundary take the available source instead of stretching glyphs.
    if (any(greaterThan(abs(current-0.5),vec2(0.5)))) t = 1.0;
    if (any(greaterThan(abs(next-0.5),vec2(0.5)))) t = 0.0;
    vec4 first = texture(uTexA,current), second = texture(uTexB,next);
    if (uMode==8 && uInkCount>0 && all(lessThan(abs(vStageUv-vUv),vec2(.00001)))) {
      first.rgb = resolveInk(uTexA,current,first.rgb);
      second.rgb = resolveInk(uTexB,next,second.rgb);
    }
    vec4 ink = mix(first,second,t);
    float alpha = ink.a * uAlpha;
    if (alpha < 0.001) discard;
    vec3 col = ink.rgb / max(0.00001, ink.a);
    if (uMode != 7) col = surfaceEmphasis(col);
    outColor = vec4(col, alpha);
    outAux = vec4(cocEnc, absCoc, uMode == 7 ? 0.0 : measuredEmission(col), alpha);
    return;
  }

  if (uMode == 0) {
    // Compress both samples about the measured button center, fading
    // displacement out inside the native crop's four-point bleed.
    vec2 sampleUV = vUv;
    bool paper = uPaper.z>0.0 && any(greaterThan(abs(vUv-0.5),vec2(0.5)));
    if (uPressRect.z > 0.0 && uCommitMix > 0.0) {
      vec2 offset = vStageUv - uControl.xy - uControl.zw * 0.5;
      vec2 d = (abs(offset) - uControl.zw * 0.5) * uStagePx;
      float falloff = 1.0 - smoothstep(0.0, 3.8, max(d.x, d.y));
      sampleUV += offset * vec2(0.014, 0.043) * uCommitMix * falloff;
    }
#ifdef MODAL
    vec3 col = modalPlate();
#else
    vec3 col = resolveInk(uTexA,sampleUV,texture(uTexA,sampleUV).rgb);
    if (uPlateMix > 0.0) {
      vec3 next = resolveInk(uNextPlate,sampleUV,texture(uNextPlate,sampleUV).rgb);
      col = mix(col,next,uPlateMix);
    }
    // Fetch the surround after taking derivatives. Changing sampleUV at a
    // crop boundary would select a coarse mip and leave a one-pixel seam.
    if (uPaper.z>0.0) {
      vec3 pad = textureLod(uTexA,uPaper.xy,0.0).rgb;
#ifdef TEXT_SWEEP
      // A one-code transition in a desktop backdrop becomes a visible
      // band at macro scale. Level only near-identical measured paper,
      // across the plate, independently of the text box and the clock.
      float background = 1.0-smoothstep(.012,.024,length(col-pad));
      col = mix(col,pad,background);
      if (paper) col = pad;
#else
      if (paper) {
        // Continue slight variations in captured paper over the boundary.
        // Keep strong details out of the extension, including cropped type.
        vec2 edge = clamp(vUv,0.0,1.0);
        vec3 margin = textureLod(uTexA,edge,0.0).rgb;
        float distance = length((edge-vUv)*uStagePx);
        float near = 1.0-smoothstep(.013,.055,length(margin-pad));
        col = mix(pad,margin,near*(1.0-smoothstep(0.0,56.0,distance)));
      }
#endif
    }
#endif
    if (uPressTexture && uPressRect.z > 0.0 && uCommitMix > 0.0) {
      vec2 uv = (sampleUV - uPressRect.xy) / uPressRect.zw;
      vec4 pressed = texture(uTexB, uv);
      if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
        // Keep the native spring's overscan inside the measured glass.
        vec2 halfSize = uControl.zw * uStagePx * 0.5;
        vec2 p = (sampleUV - uControl.xy) * uStagePx - halfSize;
        float d = sdRoundRect(p, halfSize, uControlRadius);
        float mask = 1.0 - smoothstep(-1.4, 0.0, d);
        col = mix(col, pressed.rgb, pressed.a * mask * smoothstep(0.36, 0.50, uCommitMix));
      }
    }

    col = surfaceEmphasis(col);

    // Both shadows are evaluated on the original bed, independent of the
    // floating face. Contact softens as the broader penumbra spreads away.
    if (uBed.z > 0.0 && uLift > 0.0) {
      vec2 halfSize = uBed.zw * uStagePx * 0.5 - uFaceInset;
      vec2 p = (vStageUv - uBed.xy - 0.5 * uBed.zw) * uStagePx;
      // Separate the soft key from ambient contact. Vary the projected
      // offset and penumbra in stage points, independent of camera zoom.
      float gap = max(0.0,uHeightPx);
      float contactD = sdRoundRect(p-vec2(0.05,0.11)*gap,halfSize,uBedRadius);
      float diffuseD = sdRoundRect(p-vec2(0.24,0.46)*gap,halfSize,uBedRadius);
      float tight = 1.8+0.50*gap;
      float contact = 1.0-smoothstep(-tight,tight,contactD);
      float spread = 6.0 + 1.36*gap;
      float diffuse = 1.0-smoothstep(-spread,spread,diffuseD);
      float shadow = (0.13*exp(-gap/16.0)+0.034)*contact + (0.145+0.068*uLift)*diffuse;
      vec3 lab = rgbLightToOklab(decodeSrgb(col));
      float shade = shadow*smoothstep(0.0,0.50,uLift);
      lab.x *= 1.0 - shade * (uIsLight==0 ? 1.45 : 1.0);
      vec3 tint = rgbLightToOklab(decodeSrgb(textureLod(uPigment,vec2(0.21,0.25),3.0).rgb));
      lab.yz += tint.yz*shade*0.84;
      if (uRecessPx > .0) {
        // A milled lip on the original footprint. An opposing rim catches
        // the key while the inside edge occludes the recessed material.
        float depth = uRecessPx*smoothstep(0.0,1.0,uLift);
        float d = sdRoundRect(p,halfSize+vec2(.38*depth),uBedRadius+.38*depth);
        float reach = max(.1,depth);
        vec2 normal = normalize(sign(p)*max(abs(p)-halfSize+vec2(uBedRadius),.0)+.0001);
        float key = dot(normal,normalize(vec2(-.47,-.88)));
        float inset = 1.0-smoothstep(-.65,.65,d);
        float edge = exp(-abs(d+.38*depth)/(.75*reach));
        float ridge = exp(-abs(d-.34*depth)/(.39*reach));
        lab.x += uLift*(-.044*inset - edge*(.075+.105*key) + .048*ridge*key);
        lab.yz += tint.yz*.065*inset*uLift;
      }
      col = paint(lab);
    }

    float parentAlpha = 1.0;
    if (uPanelRadiusPx > 0.5 && uPanelSizePx.x > 10.0) {
      vec2 dPx = vStageUv * uPanelSizePx;
      vec2 dHalf = uPanelSizePx * 0.5;
      float dDisp = sdRoundRect(dPx - dHalf, dHalf - vec2(0.4), uPanelRadiusPx);
      float dAa = max(0.75, fwidth(dDisp));
      parentAlpha = 1.0 - smoothstep(-dAa * 0.65, dAa * 0.65, dDisp);
      if (parentAlpha < 0.004) discard;
      float dInset = dDisp + 0.55;
      float rimBand = 1.0 - smoothstep(0.0, max(0.85, dAa * 1.15), abs(dInset));
      vec3 rimCol = paint(vec3(uIsLight == 0 ? 1.0 : 0.18, 0.0, 0.0));
      col = mix(col, rimCol, rimBand * 0.13);
    }

    float beacon = measuredEmission(col);
    outColor = vec4(clamp(col, 0.0, 1.0), parentAlpha);
    outAux = vec4(cocEnc, absCoc, beacon, parentAlpha);
    return;
  }

  if (uMode == 1) {
    vec4 sh = texture(uTexA, vUv);
    float a = sh.a * uAlpha;
    if (uPanelRadiusPx > 0.5 && uPanelSizePx.x > 10.0) {
      vec2 dPx = vStageUv * uPanelSizePx;
      vec2 dHalf = uPanelSizePx * 0.5;
      float dDisp = sdRoundRect(dPx - dHalf, dHalf - vec2(0.4), uPanelRadiusPx);
      float dAa = max(0.75, fwidth(dDisp));
      a *= (1.0 - smoothstep(-dAa * 0.65, dAa * 0.65, dDisp));
    }
    if (a < 0.002) discard;
    vec3 shCol = paint(vec3(uIsLight == 1 ? 0.12 : 0.0, 0.0, 0.0));
    outColor = vec4(shCol, a);
    outAux = vec4(cocEnc, absCoc, 0.0, a);
    return;
  }

  if (uMode == 2) {
    vec4 aTex = texture(uTexA, vUv);
    vec4 bTex = texture(uTexB, vUv);
    if (uInkCount>0) {
      aTex.rgb = resolveInk(uTexA,vUv,aTex.rgb);
      bTex.rgb = resolveInk(uTexB,vUv,bTex.rgb);
    }
    // A split lets part of the sample change discretely during interpolation.
    float blend = uSampleMix.x < 0.0 ? uCommitMix
      : (vStageUv.x < uControl.x + uSplitOffset ? uSampleMix.y : uSampleMix.x);
    vec4 tex = mix(aTex, bTex, blend);

    vec2 px = vUv * uPanelSizePx;
    vec2 halfSz = uPanelSizePx * 0.5;
    // Keep the bevel inside any overscan of the captured surface.
    vec2 halfB = halfSz - uFaceInset;
    float dOuter = sdRoundRect(px - halfSz, halfB, uPanelRadiusPx);
    // Resolve the junction with a solid side at screen-pixel scale.
    float feather = uWallSampleUV.x < 0.0 ? .75 : mix(.75,.2,smoothstep(0.0,.32,uLift));
    float aa = max(feather, fwidth(dOuter));
    // Retain the capture's rounded alpha and soften only its crop boundary.
    float cropD = max(abs(px.x - halfSz.x) - halfSz.x, abs(px.y - halfSz.y) - halfSz.y);
    float faceD = uBed.z > 0.0 ? mix(cropD, dOuter, smoothstep(0.0, 0.32, uLift)) : cropD;
    float coverage = 1.0 - smoothstep(-0.58 * aa, 0.58 * aa, faceD);
    float finalAlpha = min(tex.a, coverage) * uAlpha;
    if (finalAlpha < 0.004) discard;

    vec3 col = surfaceEmphasis(tex.rgb / max(tex.a, 0.00001));

    // Derivative-antialiased directional SDF glass rim (upper-left key (-0.40, -0.92))
    if (uPanelSizePx.x > 10.0 && (uRimTop > 0.001 || uRimBottomDark > 0.001)) {
      float eps = 0.5;
      vec2 grad = vec2(
        sdRoundRect(px + vec2(eps, 0.0) - halfSz, halfB, uPanelRadiusPx) - sdRoundRect(px - vec2(eps, 0.0) - halfSz, halfB, uPanelRadiusPx),
        sdRoundRect(px + vec2(0.0, eps) - halfSz, halfB, uPanelRadiusPx) - sdRoundRect(px - vec2(0.0, eps) - halfSz, halfB, uPanelRadiusPx)
      );
      vec2 n = normalize(grad + vec2(1e-6));
      float dInset = dOuter + 0.50;
      float edgeBand = 1.0 - smoothstep(0.0, max(0.85, aa * 1.1), abs(dInset));
      float upperMask = pow(max(0.0, -n.y), 1.35);
      float leftMask = pow(max(0.0, -n.x), 1.35);
      float lowerMask = pow(max(0.0, n.y), 1.35);

      float whiteRim = clamp(upperMask * uRimTop + leftMask * uRimLeft, 0.0, 1.0);
      float catchX = (vUv.x + vUv.y * 0.18) - mix(-0.20, 0.92, uLift);
      float diagonal = vUv.x + vUv.y * 0.62 - mix(-0.30, 1.85, uLight.x);
      float fresnel = 0.04 + 0.96 * pow(1.0 - abs(dot(n, normalize(vec2(0.42, 0.91)))), 5.0);
      float catchLight = uBed.z > 0.0
        ? 0.14 * exp(-catchX*catchX / 0.047) * upperMask * uLift
        : exp(-diagonal*diagonal / 0.062) * (0.21 + 0.29 * fresnel);
      vec3 lab = rgbLightToOklab(decodeSrgb(col));
      lab.x = mix(lab.x, 1.0, edgeBand * min(1.0, whiteRim + catchLight));
      lab.x *= 1.0 - edgeBand * lowerMask * uRimBottomDark;
      col = paint(lab);
    }

#ifndef TEXT_SWEEP
    float breath = uBed.z > 0.0 ? (0.12 + 0.60 * uLight.z) * uLift : 0.30 + 0.70 * uLight.z;
    col = pulse(col, uCommitRect, uCommitMix * breath);
#endif
    float beacon = 0.0;
    outColor = vec4(clamp(col, 0.0, 1.0), finalAlpha);
    outAux = vec4(cocEnc, absCoc, beacon, finalAlpha);
    return;
  }

  // Mode 3: crisp co-planar trigger cutout on parent
  vec4 tex = texture(uTexA, vUv);
  float a = tex.a * uAlpha;
  if (a < 0.004) discard;
#ifdef TEXT_SWEEP
  tex.rgb = surfaceEmphasis(tex.rgb);
#endif
  outColor = vec4(tex.rgb, a);
  outAux = vec4(cocEnc, absCoc, 0.0, a);
}
`;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const DOF_FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;

uniform sampler2D uColorTex;
uniform sampler2D uAuxTex;
uniform vec2 uResolution;
uniform float uMaxBlurPx;
uniform float uDpr;

out vec4 outColor;

const float GOLDEN_ANGLE = 2.399963229728653;
const int TAPS = 48;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 centerCol = texture(uColorTex, vUv);
  vec4 centerAux = textureLod(uAuxTex, vUv, 0.0);
  float centerSigned = (centerAux.r - 0.5) * 2.0;
  float centerCoC = centerAux.g;

  float radiusPx = centerCoC * uMaxBlurPx * uDpr;
  float blurMix = smoothstep(0.15, 0.85, radiusPx);
  if (blurMix < 0.002) {
    outColor = centerCol;
    return;
  }

  vec2 invRes = 1.0 / uResolution;
  float rot = hash12(gl_FragCoord.xy) * 6.2831853;
  float mipBias = clamp(log2(max(1.0, radiusPx * 0.25)), 0.0, 2.0);

  float cW = mix(1.0, 0.06, smoothstep(0.05, 0.36, centerCoC));
  vec3 acc = centerCol.rgb * cW;
  float totalW = cW;
  // A small *fraction* of maximum blur can still span several pixels
  // on a large export. Only protect silhouettes within the sharp band.
  float sharpEdge = 1.0 - smoothstep(.55, 3.5, radiusPx);

  for (int i = 0; i < TAPS; i++) {
    float fi = float(i);
    float normR = sqrt((fi + 0.5) / float(TAPS));
    float r = normR * radiusPx;
    float theta = fi * GOLDEN_ANGLE + rot;
    vec2 offset = vec2(cos(theta), sin(theta)) * r * invRes;
    vec2 suv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

    vec4 sAux = textureLod(uAuxTex, suv, 0.0);
    float sSigned = (sAux.r - 0.5) * 2.0;
    float sCoC = sAux.g;

    float sampleMip = mipBias * smoothstep(0.08, 0.55, sCoC);
    vec4 sCol = textureLod(uColorTex, suv, sampleMip);

    float w = smoothstep(normR - 0.36, normR + 0.20, sCoC + 0.26);

    // Foreground-over-background depth-bleed protection: suppress blurry background taps
    // when gathering around a focused foreground pixel so sharp glass rims stay halo-free.
    // A hard threshold cuts a notch across a receding bevel as it
    // passes out of focus. Open the gather continuously across the edge.
    float bgReject = (1.0 - smoothstep(0.08, 0.30, centerCoC))
      * smoothstep(0.06, 0.20, sSigned - centerSigned);
    w *= (1.0 - bgReject * sharpEdge * 0.92);

    float fgBlock = (1.0 - smoothstep(0.04, 0.32, centerCoC)) * smoothstep(0.06, 0.28, sSigned - centerSigned);
    w *= mix(1.0, 0.08, fgBlock * sharpEdge);

    float opticalWeight = mix(0.90, 1.10, 1.0 - normR);
    w *= opticalWeight;

    acc += sCol.rgb * w;
    totalW += w;
  }

  vec4 blurredCol = vec4(acc / max(totalW, 1e-5), 1.0);
  outColor = mix(centerCol, blurredCol, blurMix);
}
`;

// Pass 3: CoC-suppressed micro-bloom + single screen-space OKLab architectural falloff (ZERO black vignette!) + Inspector + Dither
const FINISH_FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;

uniform sampler2D uDofTex;
uniform sampler2D uRawColorTex;
uniform sampler2D uGuideTex;
uniform bool uHasGuide;
uniform sampler2D uAuxTex;
uniform vec2 uResolution;
uniform float uBeaconStrength;
uniform float uKeyLight;
uniform int uSelectiveGlow;
uniform int uInspector;
uniform int uIsLight;
uniform float uDpr;

out vec4 outColor;

${OKLAB_GLSL}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// A two-scale veil from measured, focused, chromatic emitters. The broad
// lobe only carries a fraction of the energy of the small contact lobe.
vec3 spill(vec2 uv, float span) {
  vec3 light = vec3(0);
  float level = max(0.0,log2(span * 0.62));
  for(int i=0; i<13; i++) {
    float a = float(i) * 2.399963;
    float r = float(i)/13.0;
    vec2 tap = uv + vec2(cos(a),sin(a))*sqrt(r)*span/uResolution;
    vec4 aux = textureLod(uAuxTex,tap,level);
    if (aux.b <= 0.0) continue;
    vec3 ink = textureLod(uRawColorTex,tap,level).rgb;
    float power = smoothstep(0.05,0.38,aux.b) * (1.0-smoothstep(0.06,0.34,aux.g));
    light += power*ink*(1.0-r);
  }
  return light / 7.0;
}

void main() {
  vec3 col = texture(uDofTex, vUv).rgb;
  vec4 aux = textureLod(uAuxTex, vUv, 0.0);

  // CoC-suppressed micro-bloom strictly on focused glowing marks/beacons (zero defocused flecks!)
  float cocSuppress = 1.0 - smoothstep(0.0, 0.35, aux.g);
  if (uSelectiveGlow == 1 && uBeaconStrength > 0.001) {
    vec3 bloom = spill(vUv,11.0*uDpr) + 0.78*spill(vUv,35.0*uDpr);
    col += (1.0-col) * uBeaconStrength * bloom * (0.35 + 0.65*cocSuppress);
  } else if (uBeaconStrength > 0.001 && cocSuppress > 0.01) {
    vec2 px = (3.0 * uDpr) / uResolution;
    vec3 bAcc = vec3(0.0);
    float bW = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(float(x), float(y)) * px * 1.8;
        vec2 uvSample = clamp(vUv + o, vec2(0.001), vec2(0.999));
        vec4 sAux = textureLod(uAuxTex, uvSample, 0.0);
        float m = sAux.b * (1.0 - smoothstep(0.0, 0.35, sAux.g));
        vec3 c = texture(uRawColorTex, uvSample).rgb;
        float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float kw = (x == 0 && y == 0) ? 2.0 : 1.0;
        bAcc += c * m * smoothstep(0.28, 0.85, luma) * kw;
        bW += kw;
      }
    }
    col += (bAcc / bW) * uBeaconStrength * cocSuppress;
  }

  // Single gentle screen-space architectural falloff in OKLab (NO spotlight blackout, NO black vignette!)
  vec2 q = abs(vUv - 0.5) * 2.0;
  float edge = sqrt(length(q*q));
  float falloff = smoothstep(0.52, 1.14, edge);
  float key = clamp(0.62 * vUv.x + 0.38 * vUv.y, 0.0, 1.0);
  vec3 lab = rgbLightToOklab(decodeSrgb(col));
  if (uIsLight == 0) {
    float dL = -0.018 * falloff + mix(0.008, -0.008, key);
    lab.x = max(0.145, lab.x + dL);
  } else {
    float dL = -0.014 * falloff + mix(0.005, -0.005, key);
    lab.x = clamp(lab.x + dL, 0.0, 0.992);
  }
  // A broad, fixed area light. Roll off neutral highlights on light
  // surfaces and graze the charcoal toe on dark ones. Saturated ink and
  // small emissive marks retain their own hue and exposure.
  if (uKeyLight > 0.0) {
    vec2 r = vUv-vec2(.24,.68);
    float distance = dot(r,vec2(-.37,.93));
    float lamp = exp(-3.4*dot(r,r)-3.8*distance*distance);
    float neutral = (1.0-smoothstep(.025,.10,length(lab.yz)))*uKeyLight;
    if (uIsLight == 1) {
      float paper = neutral*smoothstep(.48,.95,lab.x);
      lab.x -= (.064-.042*lamp)*paper;
      lab.z -= (.006-.003*lamp)*paper;
    } else {
      float paper = neutral*(1.0-smoothstep(.17,.48,lab.x));
      lab.x += (.008+.063*lamp)*paper;
      lab.z -= .004*lamp*paper;
    }
  }
  col = clamp(encodeSrgb(oklabToRgbLight(lab)), 0.0, 1.0);

  if (uInspector == 1) {
    float sCoc = (aux.r - 0.5) * 2.0;
    float aCoc = abs(sCoc);

    vec3 sharpCol = paint(vec3(0.71, -0.050, -0.140));
    vec3 nearCol  = paint(vec3(0.795, 0.018, 0.072));
    vec3 farCol   = paint(vec3(0.60, -0.012, -0.044));

    float inBand = 1.0 - smoothstep(0.04, 0.14, aCoc);
    col = mix(col, sharpCol, inBand * 0.18);

    if (sCoc < -0.14) {
      col = mix(col, nearCol, clamp((-sCoc - 0.14) * 0.28, 0.0, 0.24));
    } else if (sCoc > 0.14) {
      col = mix(col, farCol, clamp((sCoc - 0.14) * 0.26, 0.0, 0.22));
    }

    float line0 = 1.0 - smoothstep(0.004, 0.014, aCoc);
    float line25 = 1.0 - smoothstep(0.004, 0.013, abs(aCoc - 0.25));
    float line50 = 1.0 - smoothstep(0.004, 0.013, abs(aCoc - 0.50));
    col = mix(col, paint(vec3(0.975, 0.0, 0.0)), line0 * 0.72);
    col = mix(col, sharpCol, line25 * 0.48);
    col = mix(col, (sCoc < 0.0 ? nearCol : farCol), line50 * 0.42);
  }

  float d1 = hash12(gl_FragCoord.xy);
  float d2 = hash12(gl_FragCoord.xy + vec2(17.13, 41.79));
  col += (d1 + d2 - 1.0) / 255.0;

  if (uHasGuide) {
    vec4 overlay = texture(uGuideTex,vec2(vUv.x,1.0-vUv.y));
    col = col*(1.0-overlay.a)+overlay.rgb;
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function compileShader(gl, type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`GLSL compile error: ${info}`);
  }
  return s;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`GLSL link error: ${info}`);
  }
  return prog;
}

// WebGL texture filters for interpolation within a level and across mip levels.
const TEXTURE_INTERPOLATION = 0x2601;
const TEXTURE_MIPMAP_INTERPOLATION = 0x2703;

function createSolidTexture(gl, r, g, b, a) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, TEXTURE_INTERPOLATION);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, TEXTURE_INTERPOLATION);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load texture: ${url}`));
    img.src = url;
  });
}

function uploadTexture(gl, img, anisoExt, maxAniso, reuse = null, premultiply = false) {
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  const scale = Math.min(1, limit / Math.max(width, height));
  let source = img;
  if (scale < 1) {
    source = document.createElement('canvas');
    source.width = Math.round(width * scale);
    source.height = Math.round(height * scale);
    source.getContext('2d').drawImage(img, 0, 0, source.width, source.height);
  }
  const tex = reuse || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, TEXTURE_MIPMAP_INTERPOLATION);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, TEXTURE_INTERPOLATION);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (anisoExt && maxAniso > 1) {
    gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
  }
  return { tex, width, height };
}

// Both silhouettes share the 32 pt pointing-hand canvas and (13,8)
// hotspot. Supersample the outline once, including a 2 pt contact penumbra,
// then let the stage's perspective derivatives select the appropriate mip.
const POINTER_SIZE = 32;
const POINTER_HOT = [13, 8];
function pointerImage(hand) {
  const surface = document.createElement('canvas');
  const density = 32;
  surface.width = surface.height = POINTER_SIZE * density;
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  ctx.scale(density, density);
  const ink = 'oklab(0.17 0 0)';
  const paper = 'oklab(1 0 0)';
  const path = new Path2D(hand
    ? 'M11.55 16.5 V9.1 C11.55 7.2 14.5 7.2 14.5 9.1 V13.2 Q16.6 12.1 17.2 13.94 Q19.25 13 19.79 14.94 Q22.2 14.54 22.2 17.66 V19.1 C22.2 23.48 19.87 25.5 16.44 25.5 C13.25 25.5 11.93 24.24 10.02 21.68 L7.58 18.37 C6.58 16.78 8.41 15.4 9.83 16.71 L11.55 18.34 Z'
    : 'M13 8 V23.63 L16.96 19.82 L19.8 26.32 L22.52 25.1 L19.69 18.79 H25.1 Z');
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = hand ? ink : paper;
  ctx.lineWidth = hand ? 1.2 : 1.78;
  ctx.shadowColor = 'oklab(0 0 0 / 0.45)';
  ctx.shadowBlur = 2 * density;
  ctx.shadowOffsetY = density;
  ctx.stroke(path);
  ctx.shadowBlur = ctx.shadowOffsetY = 0;
  ctx.shadowColor = 'oklab(0 0 0 / 0)';
  const lacquer = ctx.createRadialGradient(15,11,0,15,11,17);
  lacquer.addColorStop(0,hand ? paper : 'oklab(.29 0 0)');
  lacquer.addColorStop(1,hand ? 'oklab(.94 0 0)' : ink);
  ctx.fillStyle = lacquer;
  ctx.fill(path);
  if (hand) {
    ctx.lineWidth = 1.08;
    ctx.stroke(path);
    ctx.stroke(new Path2D('M14.5 13.2 V15.44 M17.2 13.94 V15.98 M19.79 14.94 V16.73'));
  }
  return surface;
}

export function createMacroframeStage(canvas, options = {}) {
  if (!firstShot) throw new Error('Call configure(spec) before creating a stage');
  // Pin this stage to one configuration, including throughout async loads.
  const configs = Object.assign(Object.create(null), SHOT_CONFIGS);
  const version = ENGINE_VERSION;
  const stageThemes = themes;
  const stageLightTheme = lightTheme;
  const stageMeasurements = measurements;
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    depth: true,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    powerPreference: 'low-power',
  });
  if (!gl) throw new Error('WebGL2 context unavailable');

  const anisoExt = gl.getExtension('EXT_texture_filter_anisotropic');
  const maxAniso = anisoExt ? Math.min(16, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;

  const assetMap = options.assetMap || {};
  const mappedAsset = (rel) => {
    const clean = rel.replace(/^\.\//, '');
    return assetMap[clean] || assetMap[`./${clean}`];
  };
  const resolveAsset = rel => mappedAsset(rel) || rel;

  let state = {
    shotId: options.shotId ?? firstShot,
    theme: options.theme ?? stageThemes[0],
    playing: options.autoplay !== false && !options.reducedMotion,
    loop: options.loop !== false,
    reducedMotion: Boolean(options.reducedMotion),
    inspector: Boolean(options.inspector),
    lesson: Boolean(options.lesson),
    controls: {},
    straight: false,
    frame: options.reducedMotion ? CHOREOGRAPHY.settledFrame : 0,
    ready: false,
  };

  // Compile only the scene variants used by this stage. Keep the original
  // lighting path independent of text coverage and its derivatives.
  const scenePrograms = new Map();
  const sceneKey = cfg => (cfg.emphasis?.mode === 'text-sweep' ? 1 : 0) + (cfg.modal ? 2 : 0);
  for (const cfg of Object.values(configs)) {
    const key = sceneKey(cfg);
    if (scenePrograms.has(key)) continue;
    const program = linkProgram(gl, PASS1_VERT, pass1Frag(key & 1, cfg.modal));
    const uniforms = {};
    for (const name of [
      'uMVP','uMV','uLocalRect','uZ','uMode','uIsLight','uControl','uControlLight','uPressRect','uControlRadius','uStagePx','uBed','uLift','uBedRadius','uFaceInset',
      'uTexA','uTexB','uAlpha','uCommitMix','uPanelRadiusPx','uPanelSizePx',
      'uFocusCamZ','uFocusRowAlign','uFocusLocalX','uLayerDepthBias',
      'uAperture','uFocusKnee','uRimTop','uRimLeft','uRimBottomDark',
      'uAccentA','uAccentB','uCommitRect','uSampleMix','uSplitOffset','uLight',
      'uOverscan','uEmission','uInkRect[0]','uInkSamples[0]','uInkRadius[0]','uInkCount',
      'uPaper','uMotion','uNextPlate','uPlateMix','uPressTexture',
      'uWallDepth','uHeightPx','uRecessPx','uWallSampleUV','uPigment',
      'uSheen','uTextPaper','uTextInk','uMatte','uMatteRect',
      'uTextRect','uTextSweep',
      'uModalRect','uTriggerRect','uWindowRect','uModalPose','uModalMix','uHighlight','uResult',
    ]) uniforms[name] = gl.getUniformLocation(program, name);
    scenePrograms.set(key, { program, uniforms });
  }

  const progDof = linkProgram(gl, FULLSCREEN_VERT, DOF_FRAG);
  const progFin = linkProgram(gl, FULLSCREEN_VERT, FINISH_FRAG);
  const uDof = {};
  for (const name of ['uColorTex','uAuxTex','uResolution','uMaxBlurPx','uDpr']) {
    uDof[name] = gl.getUniformLocation(progDof, name);
  }
  const uFin = {};
  for (const name of ['uDofTex','uRawColorTex','uGuideTex','uHasGuide','uAuxTex','uResolution','uBeaconStrength','uKeyLight','uSelectiveGlow','uInspector','uIsLight','uDpr']) {
    uFin[name] = gl.getUniformLocation(progFin, name);
  }

  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  const quadVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    0, 0, 0, 1,
    1, 0, 1, 1,
    0, 1, 0, 0,
    1, 1, 1, 0,
  ]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

  const fsVao = gl.createVertexArray();
  gl.bindVertexArray(fsVao);
  const fsVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fsVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.bindVertexArray(null);

  const fallbackTex = createSolidTexture(gl, 0, 0, 0, 0);

  let fbW = 0, fbH = 0, dpr = 2;
  let fboScene = null, texSceneColor = null, texSceneAux = null, rbDepth = null;
  let fboDof = null, texDofColor = null;

  function makeColorTex(w, h, withMipmaps = false) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, withMipmaps ? TEXTURE_MIPMAP_INTERPOLATION : TEXTURE_INTERPOLATION);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, TEXTURE_INTERPOLATION);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (withMipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  function disposeFramebuffers() {
    if (fboScene) gl.deleteFramebuffer(fboScene);
    if (texSceneColor) gl.deleteTexture(texSceneColor);
    if (texSceneAux) gl.deleteTexture(texSceneAux);
    if (rbDepth) gl.deleteRenderbuffer(rbDepth);
    if (fboDof) gl.deleteFramebuffer(fboDof);
    if (texDofColor) gl.deleteTexture(texDofColor);
  }

  function ensureFramebuffers() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(2, Math.round((rect.width || canvas.width || 960) * dpr));
    const targetH = Math.max(2, Math.round((rect.height || canvas.height || 540) * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    if (fbW === targetW && fbH === targetH && fboScene) return;

    disposeFramebuffers();

    fbW = targetW; fbH = targetH;
    texSceneColor = makeColorTex(fbW, fbH, true);
    texSceneAux = makeColorTex(fbW, fbH, true);
    rbDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rbDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, fbW, fbH);

    fboScene = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texSceneColor, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texSceneAux, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rbDepth);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

    texDofColor = makeColorTex(fbW, fbH, false);
    fboDof = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboDof);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texDofColor, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  let activeBundle = null;
  let loadGen = 0;

  function disposeBundle(bundle) {
    if (!bundle) return;
    for (const texture of Object.values(bundle.textures)) gl.deleteTexture(texture.tex);
    for (const action of bundle.actions) {
      for (const slot of action.slots) gl.deleteTexture(slot.tex);
    }
    bundle.liveLayer?.renderer.dispose?.();
    if (bundle.liveLayer?.tex) gl.deleteTexture(bundle.liveLayer.tex);
  }

  async function loadBundle(shotId, theme) {
    const key = `${shotId}:${theme}`;
    const base = `layers/${shotId}/${theme}`;
    const metaResp = await fetch(resolveAsset(`${base}/meta.json`));
    if (!metaResp.ok) throw new Error(`Failed loading meta.json for ${key}: ${metaResp.status}`);
    const meta = await metaResp.json();
    const cfg = configs[shotId];
    if (!(meta.stage?.width > 0 && meta.stage?.height > 0)) throw new Error('Missing stage dimensions for ' + key);
    if (cfg.canvasModule && !(meta.liveCanvas?.rect && meta.liveCanvas.width > 0 && meta.liveCanvas.height > 0)) {
      throw new Error('Missing live canvas geometry for ' + key);
    }
    if (!cfg.persistentPlate && !meta.panelRect) throw new Error('Missing panel geometry for ' + key);
    if (cfg.emphasis?.mode === 'text-sweep' && !meta.textRect) {
      throw new Error('Missing measured text rectangle for ' + key);
    }
    if (cfg.modal) {
      const { trigger, enter, exit } = cfg.modal;
      const win = meta.windowRect;
      if (!cfg.persistentPlate || !meta.opening || !win || !meta.modalRect || !meta.triggerRect ||
          meta.actions?.length !== 2 || !meta.actions.every(a => a.files.length === 1 &&
            ['x', 'y', 'w', 'h'].every(k => Math.abs(a.rect[k] - win[k]) < 1e-5))) {
        throw new Error('Expected measured trigger, modal, opening and two full-window stills for ' + key);
      }
      const [selection, result] = meta.actions.map(a => sequenceFor(cfg, a.id).alpha);
      if (!(trigger[0] < trigger[1] && trigger[1] < trigger[2] && trigger[2] < trigger[3] &&
            selection?.length === 2 && result?.length === 2 && enter[0] < enter[1] &&
            enter[1] <= selection[0] && selection[0] < selection[1] && selection[1] === result[0] &&
            exit[0] <= result[0] && result[0] < exit[1] &&
            exit[1] <= result[1] && result[1] < CHOREOGRAPHY.totalFrames - 1)) {
        throw new Error('Invalid modal timing for ' + key);
      }
    }
    evaluateTimeline(0, cfg, meta);
    if (cfg.surfaceLift && !meta.bedRect) {
      throw new Error(`Incomplete surface geometry for ${key}`);
    }

    const files = { parent: 'parent.png' };
    if (meta.opening) files.opening = 'opening.png';
    if (meta.flatCommit) files.flatCommit = 'state-commit.png';
    if (meta.seated) files.seated = 'seated.png';
    if (!cfg.persistentPlate) {
      files.foreground = 'foreground.png';
      files.stateCommit = 'state-commit.png';
    }
    if (meta.triggerRect && !cfg.surfaceLift && !cfg.persistentPlate) {
      files.triggerActive = 'trigger-active.png';
      files.shadowContact = 'shadow-contact.png';
      files.shadowDiffuse = 'shadow-diffuse.png';
    }
    if (meta.controlPress?.file) files.controlPress = meta.controlPress.file;
    const load = file => loadImage(resolveAsset(`${base}/${file}`));
    const [images, actions, canvasModule] = await Promise.all([
      Promise.all(Object.values(files).map(load)),
      Promise.all((meta.actions || []).map(async action => ({
        rect: action.rect, images: await Promise.all(action.files.map(load)), slots: [],
      }))),
      cfg.canvasModule ? import(new URL(resolveAsset(cfg.canvasModule), document.baseURI).href) : null,
    ]);
    let liveLayer = null;
    // Plug-ins own drawing into the detached surface. render(pose, ev) must
    // paint synchronously after the optional ready promise has resolved.
    if (canvasModule) {
      const surface = document.createElement('canvas');
      surface.width = meta.liveCanvas.width;
      surface.height = meta.liveCanvas.height;
      const renderer = await canvasModule.createLiveCanvas(surface, { theme, meta, cfg });
      try {
        await renderer.ready;
      } catch (error) {
        renderer.dispose?.();
        throw error;
      }
      liveLayer = { surface, renderer, tex: null };
    }
    const textures = {};
    Object.keys(files).forEach((key, i) => {
      if (!images[i]) return;
      const premultiply = key === 'foreground' || key === 'stateCommit';
      textures[key] = uploadTexture(gl, images[i], anisoExt, maxAniso, null, premultiply);
    });
    const matte=stageMeasurements?.[key]?.matte;
    if(matte?.data){
      const tex=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,matte.width,matte.height,0,gl.RED,gl.UNSIGNED_BYTE,
        Uint8Array.from(atob(matte.data),c=>c.charCodeAt(0)));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      textures.matte={tex};
    }
    if (cfg.pointer) {
      textures.arrow = uploadTexture(gl, pointerImage(false), anisoExt, maxAniso, null, true);
      textures.hand = uploadTexture(gl, pointerImage(true), anisoExt, maxAniso, null, true);
    }
    return { key, shotId, theme, meta, textures, liveLayer, actions };
  }

  // Keep only the two bracketing native control samples resident per crop.
  // A seek never depends on the last frame displayed.
  function actionExposure(action, index) {
    const pair = [Math.floor(index), Math.ceil(index) % action.images.length];
    return pair.map(i => {
      const hit = action.slots.find(slot => slot.index === i);
      if (hit) return hit.tex;
      const spare = action.slots.find(slot => !pair.includes(slot.index));
      const { tex } = uploadTexture(gl, action.images[i], anisoExt, maxAniso, spare?.tex, true);
      if (spare) spare.index = i;
      else action.slots.push({ index: i, tex });
      return tex;
    });
  }

  const fullStageLocal = [
    -CAMERA_DEFAULTS.stageWidth / 2,
    -CAMERA_DEFAULTS.stageHeight / 2,
    CAMERA_DEFAULTS.stageWidth,
    CAMERA_DEFAULTS.stageHeight,
  ];

  let lastFrameTelemetry = {
    fps: 60,
    frameMs: 16.6,
    focusCamZ: CAMERA_DEFAULTS.baseCameraDist,
    liftedZ: 0.012,
    focusOnElevated: 0.0,
    beatLabel: 'Establish',
  };
  const frameTimes = [];
  let guideSurface, guideTexture;

  function renderGuide(cfg, meta, ev, mats) {
    if (!state.lesson || state.straight || !cfg.lesson || !options.drawLesson) return null;
    guideSurface ??= document.createElement('canvas');
    if (guideSurface.width !== fbW || guideSurface.height !== fbH) {
      guideSurface.width = fbW;
      guideSurface.height = fbH;
    }
    const project = (u,v,z=0,panel=false) => {
      const [x,y] = mat4ProjectPoint(panel ? mats.mvpPanel : mats.mvp,[...uvToLocal(u,v),z]);
      return [(x+1)/2,(1-y)/2];
    };
    const ctx = guideSurface.getContext('2d');
    ctx.clearRect(0,0,fbW,fbH);
    ctx.save();
    const visible = options.drawLesson(ctx,{cfg,meta,ev,mats,project,contour:c=>focusContour(mats,cfg,ev,c),
      poseAt:f=>evaluateTimeline(f,cfg,meta), envelope:(beats,constantRate)=>envelope(ev.f,beats,constantRate)});
    ctx.restore();
    if (!visible) return null;
    gl.activeTexture(gl.TEXTURE3);
    if (!guideTexture) {
      guideTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,guideTexture);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,TEXTURE_INTERPOLATION);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,TEXTURE_INTERPOLATION);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    } else gl.bindTexture(gl.TEXTURE_2D,guideTexture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,guideSurface);
    return guideTexture;
  }

  function drawQuad(u1, mvp, mv, localRect, z, uniforms) {
    gl.uniformMatrix4fv(u1.uMVP, false, mvp);
    gl.uniformMatrix4fv(u1.uMV, false, mv);
    gl.uniform4f(u1.uLocalRect, localRect[0], localRect[1], localRect[2], localRect[3]);
    gl.uniform1f(u1.uZ, z);
    gl.uniform1i(u1.uMode, uniforms.mode);
    gl.uniform1f(u1.uLayerDepthBias, uniforms.layerDepthBias ?? 0.0);
    gl.uniform1f(u1.uAlpha, uniforms.alpha ?? 1.0);
    gl.uniform1f(u1.uCommitMix, uniforms.commitMix ?? 0.0);
    gl.uniform2f(u1.uMotion, uniforms.motion?.[0] ?? 0, uniforms.motion?.[1] ?? 0);
    gl.uniform1f(u1.uPanelRadiusPx, uniforms.radiusPx ?? 13.0);
    gl.uniform2f(u1.uPanelSizePx, uniforms.panelSizePx?.[0] ?? 0, uniforms.panelSizePx?.[1] ?? 0);
    gl.uniform1f(u1.uRimTop, uniforms.rimTop ?? 0.0);
    gl.uniform1f(u1.uRimLeft, uniforms.rimLeft ?? 0.0);
    gl.uniform1f(u1.uRimBottomDark, uniforms.rimBottomDark ?? 0.0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, uniforms.texA || fallbackTex);
    gl.uniform1i(u1.uTexA, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, uniforms.texB || fallbackTex);
    gl.uniform1i(u1.uTexB, 1);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, uniforms.mode===9 ? 170 : 4);
  }

  function renderFrame() {
    if (!activeBundle) return;
    ensureFramebuffers();

    const effectiveFrame = state.reducedMotion ? CHOREOGRAPHY.settledFrame : Math.min(143,state.frame);
    const shotCfg = resolveLens(configs[state.shotId],effectiveFrame,state);
    const meta = activeBundle.meta;
    const tx = activeBundle.textures;
    const isLight = meta.appearance ? meta.appearance === 'light' : state.theme === stageLightTheme;
    const opticalScale = shotCfg.referenceWidth ? fbW / shotCfg.referenceWidth : dpr;

    // Scrubbing and reduced motion share the exact settled sample.
    const ev = evaluateTimeline(effectiveFrame, shotCfg, meta);

    const liveLayer = activeBundle.liveLayer;
    if (liveLayer) {
      liveLayer.renderer.render(ev.liveCanvas, ev);
      gl.activeTexture(gl.TEXTURE0);
      if (!liveLayer.tex) {
        liveLayer.tex = uploadTexture(gl, liveLayer.surface, anisoExt, maxAniso, null, true).tex;
      } else {
        gl.bindTexture(gl.TEXTURE_2D, liveLayer.tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, liveLayer.surface);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
    }
    const aspect = fbW / fbH;
    const mats = computeShotMatrices(shotCfg, meta, ev, aspect);
    const { mv, mvp, mvShadow, mvpShadow, mvPanel, mvpPanel, liftedZ, focusCamZ, focusRowAlign, focusLocalX } = mats;
    const parentDepthBias = depthBias(shotCfg) * ev.focusOnElevated;

    // ---- PASS 1: MRT Scene + C² Thin-Lens Physical Z-Depth CoC + Beacon ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene);
    gl.viewport(0, 0, fbW, fbH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    const { program, uniforms: u1 } = scenePrograms.get(sceneKey(shotCfg));
    gl.useProgram(program);
    gl.bindVertexArray(quadVao);

    gl.uniform1i(u1.uIsLight, isLight ? 1 : 0);
    gl.uniform1f(u1.uFocusCamZ, focusCamZ);
    gl.uniform1f(u1.uFocusRowAlign, focusRowAlign);
    gl.uniform1f(u1.uFocusLocalX, focusLocalX);
    gl.uniform1f(u1.uAperture, shotCfg.aperture ?? DEFAULT_APERTURE);
    gl.uniform1f(u1.uFocusKnee, shotCfg.focusKnee ?? DEFAULT_KNEE);
    const setRect = (location, rect) => gl.uniform4f(location, rect?.x ?? 0, rect?.y ?? 0, rect?.w ?? 0, rect?.h ?? 0);
    // The opening may have a different layout. Swap the whole plane at rest,
    // never under a lifted face or across two readable text states.
    const opening = !ev.modal && tx.opening && !envelope(ev.f, shotCfg.activeFrames);
    gl.uniform1f(u1.uOverscan, shotCfg.extendEdges ? 1 : 0);
    gl.uniform3f(u1.uPaper,...(meta.paperUV ?? [0,0]),meta.paperUV ? 1 : 0);
    gl.uniform1i(u1.uPressTexture, !tx.controlPress || (tx.flatCommit && ev.commitProgress > 0) ? 0 : 1);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, tx.flatCommit?.tex || tx.seated?.tex || fallbackTex);
    gl.uniform1i(u1.uNextPlate,5);
    gl.uniform1f(u1.uPlateMix, tx.seated && !opening ? 1-smoothstep(0,.67,ev.focusOnElevated)
      : tx.flatCommit && !opening ? ev.commitProgress : 0);
    const setInk=areas=>{
      gl.uniform1i(u1.uInkCount,areas?.length ?? 0);
      if(!areas?.length)return;
      gl.uniform4fv(u1['uInkRect[0]'],areas.flatMap(({rect:r})=>[r.x,r.y,r.w,r.h]));
      gl.uniform4fv(u1['uInkSamples[0]'],areas.flatMap(r=>r.samples));
      gl.uniform1fv(u1['uInkRadius[0]'],areas.map(r=>r.radius));
    };
    setInk(meta.ink);
    setRect(u1.uEmission, shotCfg.emphasis?.mode === 'beacon' ? meta.anchors?.emission : null);
    if (ev.modal) {
      const pose = ev.modal;
      setRect(u1.uModalRect, meta.modalRect);
      setRect(u1.uTriggerRect, meta.triggerRect);
      setRect(u1.uWindowRect, meta.windowRect);
      gl.uniform4f(u1.uModalPose, pose.scale, pose.offsetY, pose.alpha, meta.modalRadiusPx ?? 12);
      gl.uniform3f(u1.uModalMix, pose.press, pose.highlight, pose.commit);
      [u1.uHighlight, u1.uResult].forEach((location, i) => {
        gl.activeTexture(gl.TEXTURE3 + i);
        gl.bindTexture(gl.TEXTURE_2D, actionExposure(activeBundle.actions[i], 0)[0]);
        gl.uniform1i(location, 3 + i);
      });
    }
    if (ev.textSweep) {
      const paint=stageMeasurements?.[activeBundle.key]?.textPaint;
      if (!paint) throw new Error('Rebuild to measure the text ink');
      const {angle,width,strength,softness}=shotCfg.emphasis;
      const exposure=opening ? 0 : ev.modal ? smoothstep(.96,1,ev.modal.alpha) : 1;
      gl.uniform4f(u1.uSheen,Math.tan(deg2rad(angle-90)),width,strength*exposure,softness);
      gl.uniform3fv(u1.uTextPaper,paint.paper.map(c=>c/255));
      gl.uniform3fv(u1.uTextInk,paint.ink.map(c=>c/255));
      const matte=stageMeasurements[activeBundle.key].matte;
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D,tx.matte?.tex || fallbackTex);
      gl.uniform1i(u1.uMatte,6);
      setRect(u1.uMatteRect,matte.rect);
      setRect(u1.uTextRect,meta.textRect);
      gl.uniform3f(u1.uTextSweep, ev.textSweep.progress, ev.textSweep.alpha,
        meta.textRect.plane === 'elevated' ? 1 : 0);
    }
    setRect(u1.uBed, opening ? null : meta.bedRect);
    const control = meta.heroSharpRects?.control;
    const elevatedControl = !opening && !shotCfg.persistentPlate && control?.plane === 'elevated';
    const parentAccents = tx.triggerActive ? null : meta.accents;
    setRect(u1.uAccentA, parentAccents?.[0]);
    setRect(u1.uAccentB, parentAccents?.[1]);
    setRect(u1.uCommitRect, meta.anchors?.commit);
    const diagonal = smoother(21, 80, ev.f);
    const accent = smoother(22, 40, ev.f) * (1 - smoother(58, 74, ev.f));
    const settlePulse = smoother(58, 75, ev.f) * (1 - smoother(81, 110, ev.f));
    gl.uniform3f(u1.uLight, diagonal, 0.64 * accent, settlePulse);
    setRect(u1.uControl, elevatedControl ? null : control);
    setRect(u1.uPressRect, elevatedControl ? null : meta.controlPress?.rect);
    gl.uniform2f(u1.uStagePx, meta.stage.width, meta.stage.height);
    const row = shotCfg.faceRadiusPx != null && meta.panelRect && meta.hoverRowRect;
    const radius = shotCfg.faceRadiusPx ?? meta.panelRadiusPx;
    gl.uniform2f(u1.uFaceInset,
      row ? (meta.panelRect.w - row.w) * meta.stage.width / 2 : 0,
      row ? (meta.panelRect.h - row.h) * meta.stage.height / 2 : 0);
    gl.uniform1f(u1.uBedRadius, radius ?? 0);
    gl.uniform1f(u1.uLift, shotCfg.surfaceLift ? ev.focusOnElevated : 0);
    const thickness = Math.min(liftedZ,shotCfg.thickness ?? 0);
    gl.uniform1f(u1.uWallDepth,thickness);
    gl.uniform2f(u1.uWallSampleUV,...(shotCfg.wallSampleUV ?? [-1,-1]));
    gl.uniform1f(u1.uHeightPx,(liftedZ-thickness)*meta.stage.width/CAMERA_DEFAULTS.stageWidth);
    gl.uniform1f(u1.uRecessPx,(shotCfg.recess ?? 0)*meta.stage.width/CAMERA_DEFAULTS.stageWidth);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D,tx.foreground?.tex || fallbackTex);
    gl.uniform1i(u1.uPigment,7);
    gl.uniform1f(u1.uControlRadius, shotCfg.controlRadiusPx ?? meta.controlRadiusPx ?? 8);
    gl.uniform2f(u1.uControlLight, ev.glint * (1 - ev.press), ev.glintPosition);

    // 1a. Extended neutral desktop backing field
    gl.disable(gl.BLEND);
    drawQuad(u1, mat4Identity(), mat4Identity(), [-1, -1, 2, 2], 0, { mode: 4 });

    const dispRadiusPx = shotCfg.displayCornerRadiusPx || 0.0;
    const dispSizePx = dispRadiusPx > 0.5 ? [meta.stage.width, meta.stage.height] : [0, 0];

    // 1b. Full-bleed inhabited parent plane (z = 0.0, sinks into creamy bokeh via uLayerDepthBias)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (tx.parent) {
      drawQuad(u1, mvp, mv, fullStageLocal, CAMERA_DEFAULTS.parentZ, {
        mode: 0,
        texA: opening || ev.modal ? tx.opening.tex : tx.parent.tex,
        texB: ev.modal ? tx.parent.tex : tx.controlPress?.tex,
        layerDepthBias: parentDepthBias,
        commitMix: ev.press,
        radiusPx: dispRadiusPx,
        panelSizePx: dispSizePx,
        alpha: 1.0,
      });
    }

    if (liveLayer) {
      drawQuad(u1, mvp, mv, uvRectToLocal(meta.liveCanvas.rect), CAMERA_DEFAULTS.parentZ, {
        mode: 5, texA: liveLayer.tex,
      });
    }

    let panelExposure = null;
    ev.actions.forEach(({ id, index, alpha }, i) => {
      if (ev.modal || opening || alpha <= 0) return;
      const action = activeBundle.actions[i];
      gl.activeTexture(gl.TEXTURE0);
      const [texA, texB] = actionExposure(action, index);
      const sequence = sequenceFor(shotCfg, id);
      if (sequence.panel) {
        // A full panel sequence replaces the face in its own pass. Its
        // endpoints can blend into the two resting native captures.
        const rest = sequence.rest ? envelope(ev.f, sequence.rest) : 0;
        panelExposure = alpha < 1 ? { texA: tx.foreground.tex, texB: texA, mix: alpha }
          : rest > 0 ? { texA, texB: tx.stateCommit.tex, mix: rest }
          : { texA, texB, mix: index % 1 };
        if (sequence.splitOffsetUV != null && alpha === 1 && !rest) {
          panelExposure.split = sequence.splitOffsetUV;
          panelExposure.discrete = Math.round(index) - Math.floor(index);
        }
        panelExposure.rect = action.rect;
        return;
      }
      const offsets = meta.actions[i].offsets;
      const motion = offsets && offsets[Math.ceil(index) % offsets.length]
        .map((v,k) => v - offsets[Math.floor(index)][k]);
      drawQuad(u1, mvp, mv, uvRectToLocal(action.rect), CAMERA_DEFAULTS.parentZ, {
        mode: 8, texA, texB, alpha, commitMix: index % 1, motion,
        layerDepthBias: parentDepthBias,
      });
    });

    // 1c. Reveal the trigger on the parent plane.
    if (tx.triggerActive && meta.triggerRect && ev.panelAlpha > 0.01) {
      drawQuad(u1, mvp, mv, uvRectToLocal(meta.triggerRect), CAMERA_DEFAULTS.parentZ + CAMERA_DEFAULTS.coplanarZ, {
        mode: 3,
        texA: tx.triggerActive.tex,
        alpha: ev.panelAlpha,
        layerDepthBias: parentDepthBias,
      });
    }

    // 1d. Calibrated dual contact + diffuse shadows grounded on the parent plane (never ray-shifted!)
    if (tx.shadowContact || tx.shadowDiffuse) {
      const shScale = (isLight ? shotCfg.shadowScaleLight : shotCfg.shadowScaleDark) ?? 1;
      if (tx.shadowDiffuse && ev.shadowAlpha > 0.005 && shScale > 0.001) {
        drawQuad(u1, mvpShadow, mvShadow, fullStageLocal, CAMERA_DEFAULTS.shadowZ, {
          mode: 1,
          texA: tx.shadowDiffuse.tex,
          layerDepthBias: parentDepthBias,
          radiusPx: dispRadiusPx,
          panelSizePx: dispSizePx,
          alpha: ev.shadowAlpha * shScale,
        });
      }
      if (tx.shadowContact && ev.shadowAlpha > 0.005 && shScale > 0.001) {
        drawQuad(u1, mvpShadow, mvShadow, fullStageLocal, CAMERA_DEFAULTS.shadowZ + 0.0004, {
          mode: 1,
          texA: tx.shadowContact.tex,
          layerDepthBias: parentDepthBias,
          radiusPx: dispRadiusPx,
          panelSizePx: dispSizePx,
          alpha: ev.shadowAlpha * shScale,
        });
      }
    }

    // 1e. Focused elevated layer (z = liftedZ, layerDepthBias = 0.0)
    if (!opening && !shotCfg.persistentPlate && tx.foreground && meta.panelRect && ev.panelAlpha > 0.004) {
      setInk(meta.faceInk);
      const baseLocal = uvRectToLocal(panelExposure?.rect ?? meta.panelRect);
      setRect(u1.uControl, elevatedControl ? control : null);
      setRect(u1.uAccentA, shotCfg.surfaceLift ? null : meta.accents?.[1]);
      setRect(u1.uAccentB, null);
      gl.uniform1f(u1.uSplitOffset, panelExposure?.split ?? 0);
      gl.uniform2f(u1.uSampleMix, panelExposure?.mix ?? -1, panelExposure?.discrete ?? panelExposure?.mix ?? -1);
      const rim = shotCfg.surfaceLift ? ev.focusOnElevated : 1;
      if (state.lesson && !state.straight && shotCfg.lesson?.section && liftedZ>.0005) {
        const alpha=envelope(ev.f,shotCfg.lesson.section);
        const [x,y,w,h]=baseLocal;
        // Terminate at the corner tangent. The scale belongs to the
        // scene, so keep the bed aperture until we reach the face.
        const inset=Math.min(h*.5,(radius??0)*CAMERA_DEFAULTS.stageHeight/meta.stage.height);
        const width=Math.min(w*.34,Math.max(w*.16,liftedZ*1.14));
        if (alpha>0) drawQuad(u1,mvp,mv,[x-width,y+h-inset,width,h],liftedZ,{
          mode:10,alpha,motion:mats.rayCompXY,layerDepthBias:parentDepthBias,panelSizePx:[fbW/1600,0],
        });
      }
      gl.uniform1f(u1.uAperture, shotCfg.panelAperture ?? shotCfg.aperture ?? DEFAULT_APERTURE);
      if (thickness > 0.00001) {
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.bindVertexArray(null);
        drawQuad(u1, mvpPanel, mvPanel, baseLocal, liftedZ, {
          mode:9, texA:tx.foreground.tex, radiusPx:radius,
          panelSizePx:[meta.panelRect.w*meta.stage.width,meta.panelRect.h*meta.stage.height],
        });
        gl.bindVertexArray(quadVao);
        gl.disable(gl.DEPTH_TEST);
      }
      drawQuad(u1, mvpPanel, mvPanel, baseLocal, liftedZ, {
        mode: 2,
        texA: panelExposure?.texA ?? tx.foreground.tex,
        texB: panelExposure?.texB ?? tx.stateCommit.tex,
        layerDepthBias: 0.0,
        alpha: ev.panelAlpha,
        commitMix: ev.commitProgress,
        radiusPx: radius ?? 13.0,
        panelSizePx: [meta.panelRect.w * meta.stage.width, meta.panelRect.h * meta.stage.height],
        rimTop: rim * (isLight ? shotCfg.lightRimTop ?? 0.46 : shotCfg.darkRimTop ?? 0.095),
        rimLeft: rim * (isLight ? shotCfg.lightRimLeft ?? 0.24 : shotCfg.darkRimLeft ?? 0.045),
        rimBottomDark: isLight ? rim * (shotCfg.lightRimBottomDark ?? 0.024) : 0.0,
      });
    }

    if (ev.cursor?.alpha > 0) {
      const { rect, hand, alpha } = ev.cursor;
      drawQuad(u1, elevatedControl ? mvpPanel : mvp, elevatedControl ? mvPanel : mv,
        uvRectToLocal(rect), elevatedControl ? liftedZ : CAMERA_DEFAULTS.parentZ, {
        layerDepthBias: elevatedControl ? 0 : parentDepthBias,
        mode: 7, texA: tx.arrow.tex, texB: tx.hand.tex, alpha, commitMix: hand,
      });
    }

    gl.bindTexture(gl.TEXTURE_2D, texSceneColor);
    gl.generateMipmap(gl.TEXTURE_2D);
    const selectiveGlow = shotCfg.emphasis?.mode === 'beacon' && Boolean(meta.anchors?.emission);
    const {beacon} = ev;
    if (selectiveGlow && beacon > 0.001) {
      gl.bindTexture(gl.TEXTURE_2D, texSceneAux);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    // ---- PASS 2: 48-tap Per-Pixel-Jittered Mip-Sampled Golden-Angle Vogel Disc DOF ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboDof);
    gl.viewport(0, 0, fbW, fbH);
    gl.disable(gl.BLEND);
    gl.useProgram(progDof);
    gl.bindVertexArray(fsVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texSceneColor);
    gl.uniform1i(uDof.uColorTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texSceneAux);
    gl.uniform1i(uDof.uAuxTex, 1);

    gl.uniform2f(uDof.uResolution, fbW, fbH);
    gl.uniform1f(uDof.uMaxBlurPx, shotCfg.maxBlurPx ?? 8);
    gl.uniform1f(uDof.uDpr, opticalScale);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // ---- PASS 3: CoC-Suppressed Micro-Bloom + Architectural OKLab Falloff + Inspector + Dither ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, fbW, fbH);
    gl.useProgram(progFin);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texDofColor);
    gl.uniform1i(uFin.uDofTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texSceneColor);
    gl.uniform1i(uFin.uRawColorTex, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, texSceneAux);
    gl.uniform1i(uFin.uAuxTex, 2);

    gl.uniform2f(uFin.uResolution, fbW, fbH);
    gl.uniform1i(uFin.uSelectiveGlow, selectiveGlow ? 1 : 0);
    gl.uniform1f(uFin.uKeyLight, shotCfg.keyLight);
    gl.uniform1f(uFin.uBeaconStrength, ev.textSweep || state.straight ? 0 : beacon *
      (isLight ? shotCfg.beaconStrengthLight ?? 0.020 : shotCfg.beaconStrengthDark ?? 0.055));
    gl.uniform1i(uFin.uInspector, state.inspector ? 1 : 0);
    gl.uniform1i(uFin.uIsLight, isLight ? 1 : 0);
    gl.uniform1f(uFin.uDpr, opticalScale);
    const guides = renderGuide(shotCfg,meta,ev,mats);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D,guides ?? fallbackTex);
    gl.uniform1i(uFin.uGuideTex,3);
    gl.uniform1i(uFin.uHasGuide,guides ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    lastFrameTelemetry = {
      ...lastFrameTelemetry,
      focusCamZ: Number(focusCamZ.toFixed(3)),
      liftedZ: Number(liftedZ.toFixed(4)),
      focusOnElevated: Number(ev.focusOnElevated.toFixed(4)),
      beatLabel: ev.beatLabel,
      driftXY: ev.driftXY, dollyZ: ev.dollyZ, track: ev.track,
      canvasFrame: ev.canvasFrame, liveCanvas: ev.liveCanvas,
      canvasRenderer: liveLayer?.renderer.getTelemetry?.() ?? null,
      cameraMove: ev.cameraMove, cursor: ev.cursor, actions: ev.actions, textSweep: ev.textSweep,
      modal: ev.modal,
      press: ev.press, commitProgress: ev.commitProgress,
      panelAlpha: ev.panelAlpha, shadowAlpha: ev.shadowAlpha,
      frame: Number(effectiveFrame.toFixed(2)),
    };
  }

  let rafId = null;
  let lastTs = 0;
  let destroyed = false;

  function tick(ts) {
    if (destroyed) return;
    rafId = requestAnimationFrame(tick);

    // Skip idle frames when paused or in reduced motion.
    if (!state.ready || !state.playing || state.reducedMotion) {
      lastTs = 0;
      return;
    }

    if (lastTs > 0) {
      const dtMs = ts - lastTs;
      frameTimes.push(dtMs);
      if (frameTimes.length > 60) frameTimes.shift();
      const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
      lastFrameTelemetry.frameMs = Number(avg.toFixed(2));
      lastFrameTelemetry.fps = Math.round(1000 / Math.max(1, avg));

      // Carry elapsed time across missed frames. Bound the jump after the
      // tab sleeps without trapping a slow software renderer at frame zero.
      const dtSec = document.hidden ? 0 : Math.min(dtMs, 500) / 1000;
      const shotDuration = configs[state.shotId]?.durationSec ?? CHOREOGRAPHY.durationSec;
      state.frame += dtSec * (CHOREOGRAPHY.totalFrames / shotDuration);
      if (state.frame >= CHOREOGRAPHY.totalFrames) {
        if (state.loop) state.frame = state.frame % CHOREOGRAPHY.totalFrames;
        else {
          state.frame = CHOREOGRAPHY.totalFrames - 1;
          state.playing = false;
        }
      }
    }
    lastTs = ts;

    renderFrame();
    if (options.onFrame) options.onFrame(getTelemetry());
  }

  async function switchAsset(shotId, theme) {
    if (destroyed) throw new Error('Stage has been destroyed');
    if (!Object.hasOwn(configs, shotId)) throw new Error('Unknown shot: ' + shotId);
    if (!stageThemes.includes(theme)) throw new Error('Unknown theme: ' + theme);
    const gen = ++loadGen;
    if (state.shotId !== shotId) {
      state.controls = {};
      state.movieLens = null;
      state.straight = false;
    }
    state.shotId = shotId;
    state.theme = theme;
    state.zoomLimits = stageMeasurements?.[shotId+':'+theme]?.zoomLimits;
    state.ready = false;
    const reuse = activeBundle?.shotId === shotId && activeBundle.theme === theme;
    const bundle = reuse ? activeBundle : await loadBundle(shotId, theme);
    if (destroyed || gen !== loadGen) {
      if (!reuse) disposeBundle(bundle);
      return;
    }
    if (!reuse) disposeBundle(activeBundle);
    activeBundle = bundle;
    state.ready = true;
    renderFrame();
    if (options.onShotChange) options.onShotChange(shotId);
    if (options.onFrame) options.onFrame(getTelemetry());
  }

  function getTelemetry() {
    const shotCfg = resolveLens(configs[state.shotId],state.reducedMotion ? 96 : Math.min(143,state.frame),state);
    const camMetrics = computeShotCameraMetrics(shotCfg);
    const shotDuration = configs[state.shotId]?.durationSec ?? CHOREOGRAPHY.durationSec;
    return {
      version,
      shotId: state.shotId,
      theme: state.theme,
      playing: state.playing,
      loop: state.loop,
      reducedMotion: state.reducedMotion,
      inspector: state.inspector,
      lesson: state.lesson,
      straight: state.straight,
      aperture: shotCfg.aperture,
      keyLight: shotCfg.keyLight,
      shine: shotCfg.emphasis?.mode==='text-sweep' ? shotCfg.emphasis.strength : null,
      angle: shotCfg.angle,
      zoomLimit: shotCfg.zoomLimit,
      controls:{...state.controls},
      ...(state.movieLens && {movieLens:{...state.movieLens}}),
      ready: state.ready,
      fps: lastFrameTelemetry.fps,
      frameMs: lastFrameTelemetry.frameMs,
      frame: state.reducedMotion ? CHOREOGRAPHY.settledFrame : Number(state.frame.toFixed(2)),
      durationSec: shotDuration,
      timeSec: Number((((state.reducedMotion ? CHOREOGRAPHY.settledFrame : state.frame) / CHOREOGRAPHY.totalFrames) * shotDuration).toFixed(2)),
      beatLabel: lastFrameTelemetry.beatLabel,
      driftXY: lastFrameTelemetry.driftXY,
      dollyZ: lastFrameTelemetry.dollyZ,
      track: lastFrameTelemetry.track,
      canvasFrame: lastFrameTelemetry.canvasFrame,
      liveCanvas: lastFrameTelemetry.liveCanvas,
      canvasRenderer: lastFrameTelemetry.canvasRenderer,
      cameraMove: lastFrameTelemetry.cameraMove,
      cursor: lastFrameTelemetry.cursor,
      actions: lastFrameTelemetry.actions,
      textSweep: lastFrameTelemetry.textSweep ?? null,
      ...(lastFrameTelemetry.modal && { modal: lastFrameTelemetry.modal }),
      press: lastFrameTelemetry.press, commitProgress: lastFrameTelemetry.commitProgress,
      panelAlpha: lastFrameTelemetry.panelAlpha,
      shadowAlpha: lastFrameTelemetry.shadowAlpha,
      focusCamZ: lastFrameTelemetry.focusCamZ,
      liftedZ: lastFrameTelemetry.liftedZ,
      focusOnElevated: lastFrameTelemetry.focusOnElevated,
      elevatedZ: camMetrics.elevatedZ,
      focusKnee: camMetrics.focusKnee,
      parentDepthBias: camMetrics.parentDepthBias,
      tiltRxDeg: camMetrics.tiltRxDeg,
      tableSpinDeg: camMetrics.tableSpinDeg,
      camRollDeg: camMetrics.camRollDeg,
      zoom: camMetrics.zoom,
      cameraDistance: CAMERA_DEFAULTS.baseCameraDist + (shotCfg.standoff ?? 0) - (lastFrameTelemetry.dollyZ ?? 0),
      focusRowAlign: camMetrics.focusRowAlign,
      risingBaselineDeg: camMetrics.risingBaselineDeg,
      uprightAngleDeg: camMetrics.uprightAngleDeg,
      cornerAngleDeg: camMetrics.cornerAngleDeg,
      isofocusAngleDeg: CAMERA_DEFAULTS.isofocusAngleDeg,
      focusCrossTextDeg: CAMERA_DEFAULTS.focusCrossTextDeg,
      maxAnisotropy: maxAniso,
    };
  }

  function getHeroSharpnessAudit(frame = CHOREOGRAPHY.settledFrame) {
    if (!state.ready || !activeBundle) return null;
    ensureFramebuffers();
    const shotCfg = resolveLens(configs[state.shotId],frame,state);
    const aspect = fbW > 0 && fbH > 0 ? fbW / fbH : 16 / 9;
    return {
      theme: state.theme,
      ...auditShotSharpness(shotCfg, activeBundle.meta, frame, aspect),
    };
  }

  const ro = new ResizeObserver(() => {
    if (!destroyed && state.ready) renderFrame();
  });
  ro.observe(canvas);

  const readyPromise = switchAsset(state.shotId, state.theme);
  rafId = requestAnimationFrame(tick);

  const repaint = () => {
    if (state.ready) renderFrame();
    options.onFrame?.(getTelemetry());
  };
  return {
    ready: readyPromise,
    setShot: (shotId) => switchAsset(shotId, state.theme),
    setTheme: (theme) => switchAsset(state.shotId, theme),
    play: () => {
      if (state.reducedMotion) return;
      if (state.frame >= CHOREOGRAPHY.totalFrames - 1.5) state.frame = 0;
      lastTs = 0;
      state.playing = true;
    },
    pause: () => { state.playing = false; },
    setFrame: (f, lens = null) => {
      if (lens !== null) validateMovieLens(lens);
      state.movieLens = lens && {...lens};
      state.frame = Math.max(0, Math.min(CHOREOGRAPHY.totalFrames - 1, Number(f) || 0));
      if (state.ready) renderFrame();
      if (options.onFrame) options.onFrame(getTelemetry());
    },
    setLoop: (v) => { state.loop = Boolean(v); },
    setLesson: (value) => {
      state.lesson = Boolean(value);
      repaint();
    },
    setStraight: (value) => {
      state.straight = Boolean(value);
      repaint();
    },
    setControls: (settings = {}) => {
      const ranges = {angle:[0,1],aperture:[0,8],zoom:[0.5,5],elevatedZ:[0,0.35],focusRowAlign:[0,1],shine:[0,1]};
      for (const [name,v] of Object.entries(settings)) {
        if (!Object.hasOwn(ranges,name) || !Number.isFinite(v) || v<ranges[name][0] || v>ranges[name][1])
          throw new RangeError('Invalid optical control: '+name);
      }
      state.controls = {...settings};
      state.straight = false;
      repaint();
    },
    setInspector: (v) => {
      state.inspector = Boolean(v);
      if (state.ready) renderFrame();
      if (options.onFrame) options.onFrame(getTelemetry());
    },
    setReducedMotion: (v) => {
      state.reducedMotion = Boolean(v);
      if (state.reducedMotion) {
        state.playing = false;
        state.frame = CHOREOGRAPHY.settledFrame;
      }
      if (state.ready) renderFrame();
      if (options.onFrame) options.onFrame(getTelemetry());
    },
    renderNow: () => { if (state.ready) renderFrame(); },
    getTelemetry,
    getHeroSharpnessAudit,
    getCameraPairwiseDelta: () => computeCameraPairwiseDelta(configs),
    getMeta: () => activeBundle?.meta || null,
    getLiveCanvas: () => activeBundle?.liveLayer?.surface ?? null,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      state.ready = false;
      state.playing = false;
      disposeBundle(activeBundle);
      activeBundle = null;
      disposeFramebuffers();
      gl.deleteTexture(fallbackTex);
      if (guideTexture) gl.deleteTexture(guideTexture);
      gl.deleteVertexArray(quadVao);
      gl.deleteVertexArray(fsVao);
      gl.deleteBuffer(quadVbo);
      gl.deleteBuffer(fsVbo);
      gl.useProgram(null);
      for (const { program } of scenePrograms.values()) gl.deleteProgram(program);
      gl.deleteProgram(progDof);
      gl.deleteProgram(progFin);
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    },
  };
}

if (typeof window !== 'undefined') {
  window.Macroframe = {
    configure,
    get ENGINE_VERSION() { return ENGINE_VERSION; },
    CAMERA_DEFAULTS,
    CHOREOGRAPHY,
    SHOT_CONFIGS,
    computeAbsCoC,
    computeShotMatrices,
    resolveLens,
    projectRectUV,
    textSweepPose,
    computeCameraPairwiseDelta,
    auditShotSharpness,
    evaluateTimeline,
    createMacroframeStage,
  };
}
