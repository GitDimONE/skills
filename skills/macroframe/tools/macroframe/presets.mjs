export const CAMERA_PRESETS = Object.freeze({
  'hero-left': Object.freeze({
    camera: Object.freeze({ tiltRxDeg: -48, tableSpinDeg: 42, camRollDeg: -16 }),
    aperture: 1.85,
    focusRowAlign: 0.42,
    keyLight: 0.66,
    extendEdges: true,
    referenceWidth: 1500,
    focusKnee: 0.72,
    maxBlurPx: 18,
  }),
  'hero-right': Object.freeze({
    camera: Object.freeze({ tiltRxDeg: -34, tableSpinDeg: -26, camRollDeg: 8 }),
    aperture: 1.8,
    focusRowAlign: 0.45,
    keyLight: 0.66,
    extendEdges: true,
    referenceWidth: 1500,
    focusKnee: 0.72,
    maxBlurPx: 18,
  }),
  'shallow-workbench': Object.freeze({
    camera: Object.freeze({ tiltRxDeg: -38, tableSpinDeg: 24, camRollDeg: -6 }),
    aperture: 1.8,
    focusRowAlign: 0.35,
    keyLight: 0.66,
    extendEdges: true,
    referenceWidth: 1500,
    focusKnee: 0.71,
    maxBlurPx: 19,
  }),
});

const freezeCopy = value => structuredClone(value);

export const SHOT_PRESETS = Object.freeze({
  'control-commit': Object.freeze({
    ...freezeCopy(CAMERA_PRESETS['hero-right']),
    persistentPlate: true,
    reflection: false,
    pointer: Object.freeze({ cursor: 'auto', size: 1.1, fadeOut: Object.freeze([70, 84]) }),
    move: Object.freeze({ name: 'Approach', travel: Object.freeze([-0.05, 0.04, 0.78]), beats: Object.freeze([6, 54, 102, 143]) }),
    commit: Object.freeze({ beats: Object.freeze([60, 126]), returnFade: 14 }),
    cues: Object.freeze([18, 56, 96]),
    labels: Object.freeze(['Approach', 'Press', 'Result']),
  }),
  'popover-bloom': Object.freeze({
    ...freezeCopy(CAMERA_PRESETS['hero-right']),
    persistentPlate: true,
    activeFrames: Object.freeze([10, 119]),
    focusRowAlign: 0.75,
    modal: Object.freeze({
      trigger: Object.freeze([1, 6, 9, 15]),
      enter: Object.freeze([10, 26]),
      exit: Object.freeze([103, 119]),
      scale: 0.955,
      offsetY: 10,
      commit: 'cut',
    }),
    pointer: Object.freeze({ trigger: true, cursor: 'auto', size: 1.08, fadeOut: Object.freeze([72, 86]) }),
    move: Object.freeze({ name: 'Bloom', travel: Object.freeze([-0.04, 0.03, 0.65]), beats: Object.freeze([6, 48, 100, 143]) }),
    cues: Object.freeze([16, 60, 96]),
    labels: Object.freeze(['Trigger', 'Select', 'Applied']),
  }),
  'surface-lift': Object.freeze({
    ...freezeCopy(CAMERA_PRESETS['hero-left']),
    surfaceLift: true,
    elevatedZ: 0.08,
    thickness: 0.024,
    recess: 0.018,
    liftBeats: Object.freeze([44, 112, 139]),
    aperture: 2.15,
    focusRowAlign: 0.65,
    move: Object.freeze({ name: 'Lift', travel: Object.freeze([0.03, 0.02, 0.55]), beats: Object.freeze([6, 56, 106, 143]) }),
    cues: Object.freeze([20, 56, 96]),
    labels: Object.freeze(['Rest', 'Lift', 'Settled']),
  }),
  'text-sheen': Object.freeze({
    ...freezeCopy(CAMERA_PRESETS['shallow-workbench']),
    persistentPlate: true,
    aperture: 1.72,
    focusRowAlign: 0.95,
    emphasis: Object.freeze({
      mode: 'text-sweep',
      beats: Object.freeze([34, 92, 106, 120]),
      angle: 118,
      width: 0.34,
      strength: 0.73,
      softness: 0.91,
    }),
    move: Object.freeze({ name: 'Sweep', travel: Object.freeze([0.02, 0.01, 0.52]), beats: Object.freeze([6, 56, 106, 143]) }),
    cues: Object.freeze([24, 62, 96]),
    labels: Object.freeze(['Establish', 'Sheen', 'Hold']),
  }),
  'live-surface': Object.freeze({
    ...freezeCopy(CAMERA_PRESETS['shallow-workbench']),
    persistentPlate: true,
    reflection: false,
    pointer: Object.freeze({ cursor: 'arrow', size: 1.06, fadeOut: Object.freeze([67, 78]) }),
    move: Object.freeze({ name: 'Follow', travel: Object.freeze([-0.04, 0.04, 0.85]), beats: Object.freeze([6, 64, 108, 143]) }),
    cues: Object.freeze([24, 56, 96]),
    labels: Object.freeze(['Approach', 'Press', 'Active']),
  }),
});

const MERGE_OBJECTS = ['camera', 'move', 'pointer', 'modal', 'emphasis', 'commit'];
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function mergeLayer(base, override) {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    if (key === 'pointer') {
      if (value === false) {
        out.pointer = false;
      } else if (value === true) {
        out.pointer = isPlainObject(out.pointer) ? structuredClone(out.pointer) : true;
      } else if (isPlainObject(value)) {
        out.pointer = isPlainObject(out.pointer)
          ? { ...structuredClone(out.pointer), ...structuredClone(value) }
          : structuredClone(value);
      } else {
        out.pointer = value;
      }
      continue;
    }
    if (key === 'emphasis' && isPlainObject(value) && isPlainObject(out.emphasis) &&
        value.mode !== undefined && value.mode !== out.emphasis.mode) {
      out.emphasis = structuredClone(value);
      continue;
    }
    if (MERGE_OBJECTS.includes(key) && isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = { ...structuredClone(out[key]), ...structuredClone(value) };
      continue;
    }
    out[key] = structuredClone(value);
  }
  return out;
}

export function applyShotPreset(shot) {
  if (!isPlainObject(shot)) throw new TypeError('Expected a shot object');
  const id = shot.id ? ` in shot "${shot.id}"` : '';
  if (shot.preset !== undefined && !Object.hasOwn(SHOT_PRESETS, shot.preset)) {
    throw new Error(`Unknown shot preset "${shot.preset}"${id}. Expected one of: ${Object.keys(SHOT_PRESETS).join(', ')}`);
  }
  if (shot.cameraPreset !== undefined && !Object.hasOwn(CAMERA_PRESETS, shot.cameraPreset)) {
    throw new Error(`Unknown camera preset "${shot.cameraPreset}"${id}. Expected one of: ${Object.keys(CAMERA_PRESETS).join(', ')}`);
  }
  const hasShotPreset = shot.preset !== undefined;
  const hasCamPreset = shot.cameraPreset !== undefined;
  let merged = {};
  if (hasShotPreset) merged = mergeLayer(merged, SHOT_PRESETS[shot.preset]);
  if (hasCamPreset) merged = mergeLayer(merged, CAMERA_PRESETS[shot.cameraPreset]);
  const presetHadPersistent = merged.persistentPlate === true;
  const presetHadSurfaceLift = merged.surfaceLift === true;
  merged = mergeLayer(merged, shot);
  if (shot.surfaceLift === true && presetHadPersistent && !Object.hasOwn(shot, 'persistentPlate')) {
    delete merged.persistentPlate;
  }
  if (shot.persistentPlate === true && presetHadSurfaceLift && !Object.hasOwn(shot, 'surfaceLift')) {
    delete merged.surfaceLift;
  }
  if (hasShotPreset) merged.preset = shot.preset;
  if (hasCamPreset) merged.cameraPreset = shot.cameraPreset;
  return merged;
}
