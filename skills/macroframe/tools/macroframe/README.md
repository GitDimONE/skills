# Macroframe

Use Node 22+ to scaffold specs, import pinned native crops, build the WebGL2 player, and package embeds. For DOM capture, verification, and movie export, install `playwright` and its matching `chrome-headless-shell`.

## Setup

If your project already has Playwright, install its matching Chromium headless shell with the second command. Otherwise run both in the project directory.

```sh
npm install --no-save --no-package-lock playwright
npx playwright install chromium --only-shell
```

The CLI looks for `playwright` in this order:

1. `MACROFRAME_PLAYWRIGHT`
2. `<cwd>/node_modules/playwright`
3. `<sourceRoot>/node_modules/playwright`
4. The CLI module path

It looks for `chrome-headless-shell` in this order:

1. `MACROFRAME_SHELL`
2. `PLAYWRIGHT_BROWSERS_PATH`
3. `~/Library/Caches/ms-playwright`
4. `~/.cache/ms-playwright` (macOS arm64/x64, Linux)

No manual env-var exports are needed for a normal local install. Verification runs headlessly on CPU SwiftShader; [movies](movie.md) can also use Metal on Apple Silicon.

Run `sh skills/macroframe/tools/macroframe/install.sh` from the repository root to install the skill and a copy of the CLI. Repeat after toolkit updates.

## Project files

Each project contains a [spec](spec.schema.json) and a pinned local HTML export or native raster layers. The CLI writes the player, runtime, contract, and layers to `.smoke-tmp/<version>/site/` beside the spec. Use a separate directory per project. For the [capture dialect](CAPTURE.md), specify a window, a single subject, and the real interaction that changes it. Read [GRAMMAR.md](GRAMMAR.md) for camera, lighting, and choreography taste.

```json
{
  "title": "Queue",
  "version": "r1",
  "themes": ["dark", "light"],
  "lightTheme": "light",
  "capture": {
    "source": { "path": "fixture.html", "sha256": "<digest of the input file>" },
    "stage": { "width": 1080, "height": 720 },
    "windowRect": "main"
  },
  "shots": [{
    "id": "save",
    "title": "Save",
    "preset": "control-commit",
    "capture": {
      "heroSharpRects": { "control": "button" },
      "after": [{ "op": "click", "selector": "button" }]
    }
  }]
}
```

`--version` prints the CLI version (`0.1.0`). The spec's `version` field names your build directory.

The schema enforces `additionalProperties: false` and runtime unknown-key rejection, so typos fail loudly with the exact offending key name.

## CLI workflow

Run from the spec directory. Pass `--spec FILE` to override the default `macroframe.spec.json`.

```sh
tool="$HOME/.agents/skills/macroframe/tools/macroframe/bin/macroframe.mjs"
node "$tool" --version
node "$tool" init --preset control-commit --fixture --out ./study
cd ./study
node "$tool" self-test
node "$tool" capture
node "$tool" fit --write
node "$tool" build
node "$tool" evidence --posters
node "$tool" verify
node "$tool" embed --out ./dist-embed
node "$tool" offline --out study.html
```

| Command | Flags and purpose |
| --- | --- |
| `init` | `[--preset NAME] [--camera NAME] [--out DIR] [--source FILE] [--fixture] [--force]`. Scaffolds a valid spec (and optional starter fixture) ready for capture. |
| `self-test` | Runs unit and runtime checks on the installed toolkit. |
| `capture` | `[--shots id,id] [--themes name,name] [--no-cpu-raster]`. Captures DOM layers or imports pinned native recipes. Defaults to `--cpu-raster` ON for deterministic software tile rasterization (pass `--no-cpu-raster` only to opt out). |
| `fit` | `[--spec FILE] [--shots id,id] [--themes name,name] [--write]`. Computes valid `{ framingCenterUV, zoom, pointer: { from, to } }` from captured `meta.json`, targeting window coverage `>= 65%`, side margins `<= 16%`, `strictFocus`, and `>= 12 pt` source / `>= 16 px` projected viewport clearance (validation floor is `8 pt` / `8 px`). |
| `build` | `[--shots id,id] [--themes name,name]`. Compiles runtime assets, binds every file by SHA-256, and validates framing, focus, and pointer clearance. |
| `evidence` | `--posters`. Writes contact sheets, 180-frame motion strips, lifted sources, settled `f96` frames, dual pointer proofs, and `evidence-report.json` under `.smoke-tmp/<version>/evidence/`. Typically takes ~1–2 min on CPU SwiftShader (180-frame motion strips per theme), whereas `movie` defaults to ANGLE Metal on Apple Silicon (~15s). |
| `verify` | `[--url LOOPBACK_URL]`. Headlessly checks a local build or served loopback copy. |
| `embed` | `[--spec FILE] --out NEW_DIR`. Outputs a chromeless `<macroframe-glance>` WebGL2 widget (`macroframe-embed.js`, `embed.html`, verified runtime/layers/posters). |
| `offline` | `--out NEW_FILE.html`. Packs a standalone single-file HTML player (destination must be new on a filesystem supporting hard links). |
| `publish` | `--dest NEW_DIR`. Copies a verified release to a fresh static folder. Check the served copy with `verify --url http://127.0.0.1:8080/index.html`. |
| `native` | `--inspect (--app BUNDLE | --input PNG)` prints non-sensitive window geometry JSON (`windowPixelDimensions`, `logicalDimensions`, `dpr`) without capturing pixels or leaking titles. `--review` captures unpinned review crops under `.smoke-tmp/`. Caches the compiled helper binary by SHA-256 of `native.m`. |
| `native-recipe` | `--dir DIR --out recipe.json [--bundle ID] [--appearance dark|light] [--dpr 2] [--window WxH] [--rect x,y,w,h]`. Scaffolds a pinned 3:2 `recipe.json` (auto-reads `review-receipt.json`, hashes PNGs, and prints the recipe pin). |
| `movie` | `--edit FILE --out NEW_DIR [--preset web|master] [--crf N] [--encoder-preset NAME] [--webp] [--webm] [--poster] [--width W] [--range START:END] [--stills ...] [--parity ...] [--raw] [--stills-only] [--audio WAV] [--renderer metal|swiftshader]`. See [movie.md](movie.md). |

Capture replaces only the selected layer directories. Build binds every runtime asset by SHA-256. Rebuild and verify after changes; a partial or remote check cannot authorize a new release.

For multi-file apps, the loopback server exposes only the entry document and registered paths. Pin every sibling CSS, JS, SVG, and font file under [source.assets](CAPTURE.md#multi-file-apps), including dependencies imported by other assets.

## Presets

### Camera presets (`cameraPreset`)

Set `cameraPreset` on a shot to inherit a tuned oblique camera and optical baseline (explicit shot fields override individual values).

| `cameraPreset` | `tiltRxDeg` | `tableSpinDeg` | `camRollDeg` | `aperture` | `focusRowAlign` | Additional defaults |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `hero-left` | `-48` | `42` | `-16` | `1.85` | `0.42` | `keyLight: 0.66`, `extendEdges: true`, `referenceWidth: 1500`, `focusKnee: 0.72`, `maxBlurPx: 18` |
| `hero-right` | `-34` | `-26` | `8` | `1.8` | `0.45` | Balanced right-anchored oblique baseline |
| `shallow-workbench` | `-38` | `24` | `-6` | `1.8` | `0.35` | `maxBlurPx: 19` |

### Archetype presets (`preset`)

Set `preset` on a shot to bundle camera, layer mode, pointer, commit, and emphasis defaults for the five common interaction studies.

| `preset` | Camera | Key defaults |
| --- | --- | --- |
| `control-commit` | `hero-right` | `persistentPlate`, pointer click, `commit.returnFade: 14`, `cues: [18, 56, 96]` |
| `popover-bloom` | `hero-right` | `persistentPlate`, `activeFrames: [10, 119]`, `modal` bloom + dismiss with `commit: "cut"`, `pointer.trigger: true` |
| `surface-lift` | `hero-left` | `surfaceLift: true`, `elevatedZ: 0.08`, `thickness: 0.024`, `recess: 0.018`, `liftBeats: [44, 112, 139]` |
| `text-sheen` | `shallow-workbench` | `persistentPlate`, `focusRowAlign: 0.95`, `emphasis: { mode: "text-sweep", angle: 118, width: 0.34, strength: 0.73, softness: 0.91, beats: [34, 92, 106, 120] }` |
| `live-surface` | `shallow-workbench` | `persistentPlate`, `pointer.cursor: "arrow"`. Pair with `canvasModule` + `capture.liveCanvas`. |

## Motion, timing, and layers

Use a 3:2 stage. The player projects it into a 16:9 view. Coordinates in `meta.json` are normalized to the stage. Move travel is a signed XYZ vector. Four ordered beats mark departure, arrival, end of hold, and return. The reference clock runs at 24 fps through frame `143`, with `durationSec` configurable from `2` to `15` (default `6.0`). Frame `96` is the accessible static pose. Opt into hard focus thresholds with `strictFocus`.

- **Persistent plate**: Use `persistentPlate: true` for flat changes. Capture native state changes with actions. Each action has a measured rectangle and an ordered set of crops. Use `sequences` keyed by action ID to control `startFrame`, `periodMs`, `alpha` beats, or `followCommit`.
- **Commit timing**: `commit.beats: [on, off]` controls the committed state interval. Add `commit.returnFade` (positive frames `1..40`, with `off + returnFade <= 143`) for a smooth end-of-loop return with no mid-frame snap-back.
- **Modal bloom**: Set `modal` with `trigger`, `enter`, and `exit` beats. The compositor uses measured trigger and panel bounds for the press, scale, fade, backdrop, and shadow. Set `commit: "cut"` when label widths change. See [modal capture](CAPTURE.md#modal-motion).
- **Surface lift**: Set `surfaceLift: true`, positive `elevatedZ`, and an opaque subject over an empty, uniform bed. Select the whole row for a moving switch. Register its animation with `sequences[id].panel: true` and make the action crop match the panel. For an anchored overlay use `rayCompensateLift: true` and `capture.bed: false`.
- **Pointer choreography**: Targets `heroSharpRects.control`. The hotspot is a fraction of this box; `from` and `to` triples are Bézier points in logical offsets from that hotspot. Timing fields are all configurable:
  - `pointer.approach`: `[start, arrive]` (default `[8, 46]`, or `[modal.trigger[2], 46]` when `pointer.trigger` is set)
  - `pointer.press`: `[start, down, up, rest]` (default `[50, 56, 57, 63]`)
  - `pointer.exit`: `[start, end]` (default `[63, 95]`)
  - `pointer.fadeIn`: `[start, end]` (default `[9, 21]`)
  - `pointer.fadeOut`: `[start, end]` (default `[78, 93]`, must start at or after `press[3]`)
  - Every positive-alpha quarter-frame needs at least `8 pt` inside the window and `8 px` inside a `1440 × 810` projected reference viewport, including the shadow (`fit` targets `>= 12 pt` / `>= 16 px`). For a modal, set `trigger: true` and place the first point over the trigger. `cursor: "auto"` changes shape on hover; `"arrow"` or `"hand"` keeps a fixed shape. `size` controls magnification.
- **Emphasis**:
  - `emphasis: {"mode":"text-sweep","beats":[34,92,106,120],"angle":118}` sweeps one neutral OKLab lightness reflection across a full phrase. See [text sweep](CAPTURE.md#text-sweep).
  - `emphasis: {"mode":"beacon","beats":[57,65,70,105]}` with a measured `emission` anchor confines bloom to a lit mark. Tune `beaconStrengthDark` or `beaconStrengthLight`.
- **Prebuilt layers**: Set `capture.source` to `"prebuilt"` and supply files under `.smoke-tmp/<version>/site/layers/ID/THEME`.
- **Live canvas**: Add `canvasModule: "./effect.js"` and set `capture.liveCanvas` to a canvas selector. Export `createLiveCanvas(surface, {theme,meta,cfg})` returning `{render(pose, timeline), ready?, getTelemetry(), dispose()}`. Use deterministic `pose.f`, `phase`, and `elapsed`. Preserve the source buffer for proof capture. Use only trusted local modules.

## Framing and diagnostics

Keep one oblique camera family per set. For several independent sets in one player, give related shots the same `cameraGroup` string. All unlabeled shots share a set. Each set allows up to `6°` tilt, `10°` spin, and `5°` roll spread with matching signs and at least `70%` of each maximum magnitude. Use Face on in the player for a flat comparison.

**`framingCenterUV` precedence** (first defined wins):

1. Shot-level `cameraCenterUV`
2. Shot-level `framingCenterUV`
3. `meta.framingCenterUV` (from `capture.framingCenterUV` or the measured window center)
4. `[0.5, 0.5]`

Because reframing resolves at build time, adjusting framing on a DOM shot only requires `build` (instant)—never a full re-capture.

The authored shot must cover at least `65%` of the viewport with the window, with no empty side margin over `16%`. The builder checks all `573` quarter-frames. Keep a full phrase visible at `28–92%` of frame width. For `subject: "dense-form"`, measure `anchors.activeRegion` around the connected fields and action (aim for `45–65%` of frame height, allowed `40–80%`). The default control scale is `12–94%` on its larger projected axis.

When `framing` or `validate` fails, errors identify the failing edge (`left|right|top|bottom`), exact `pt`/`px`/percentage measurement, frame number, and a concrete adjustment hint.

## Embed widget (`<macroframe-glance>`)

`node "$tool" embed --out NEW_DIR` outputs a chromeless WebGL2 custom element bundle (`macroframe-embed.js`, `embed.html`, verified runtime, layers, and posters) ready to drop into landing pages and docs.

For the Deploy release example, serve the bundle at `/glance/`. For other projects, replace `deploy` with your shot ID.

```html
<script type="module" src="/glance/macroframe-embed.js"></script>
<macroframe-glance
  base="/glance/"
  shot="deploy"
  theme="auto"
  interactive="replay"
></macroframe-glance>
```

- Automatically pauses off-screen and resumes on scroll via `IntersectionObserver`.
- Displays the settled `f96` poster before initialization and under `prefers-reduced-motion`.
- Syncs theme via attribute (`dark|light|auto`), ancestor `data-theme`, and `postMessage`.
- Supports optional `interactive="replay"` for click-to-replay behavior.

For encoded video delivery, `movie --preset web` defaults to width `1920`, CRF `21`, encoder preset `slow`, and H.264 High profile. Pass `--webp`, `--webm`, and `--poster` to emit matching companions. Use `pass: "split"` (`splitAt`, `dividerPx`) in an edit file to composite synchronized `faceOn` vs `beauty` views.

## Lens, guides, and playback API

Choose a study by name or number. Press Space to play/pause and `I` to inspect focus. Drag the playhead or use the three named cues. Deep link a paused pose with `#shot=save&theme=light&at=56&lesson=1`. Reduced motion shows frame `96`. Face on zeroes tilt, lift, defocus, and shine. Reset restores authored settings.

- `focusTrack`: increasing `[frame, name]` pairs finishing on the starting anchor.
- `focusRowAlign`: `0` (pure optical falloff across the page) to `1` (constant sharpness along a row).
- `focusChecks`: tested at listed frames; with `strictFocus`, misses fail the build.
- `referenceWidth`: keeps blur radii proportional to output width.
- `extendEdges`: lets plain uniform margins bleed past the crop using a measured paper sample.
- `keyLight`: `0..1` grazing light for dark surfaces and gentle highlight softening on bright paper.
- `thickness` / `recess` / `wallSampleUV`: solid edge walls and bed recess on lifted surfaces (`thickness < elevatedZ`, `recess <= thickness`).
- `lesson`: optional teaching pass with `angle`, `iris`, `band`, `path`, `section`, `notes`, `veil`, and `lockup`.

The player exposes `window.__MACROFRAME__`. Await `ready`, then `pause()`, `setLesson(true)`, and `setFrame(56.5)`. `setControls({shine: 0})` replaces visitor overrides; `{}` restores the shot. Read `getTelemetry()` after seeking. The movie exporter uses the same instance API and WebGL canvas.
