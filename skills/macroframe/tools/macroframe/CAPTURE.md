# Capturing a study

For an app window, start with [native capture](#native-window-details-on-macos) and [pin the crops](#native-crop-recipes). For an offline page, use the DOM adapter below.

## Declarative DOM capture

Run `node macroframe.mjs capture` from the spec directory (defaults to `--cpu-raster` ON for deterministic single-thread software tile rasterization and Canvas 2D; pass `--no-cpu-raster` only if opting out). Keep browser, OS, fonts, and inputs fixed when comparing hashes. Native crops, WebGL2 optics, and movie rendering are independent of this option.

Playwright is auto-resolved in order: `MACROFRAME_PLAYWRIGHT` → `<cwd>/node_modules/playwright` → `<sourceRoot>/node_modules/playwright` → CLI module path. `chrome-headless-shell` is auto-discovered via `MACROFRAME_SHELL` → `PLAYWRIGHT_BROWSERS_PATH` → `~/Library/Caches/ms-playwright` → `~/.cache/ms-playwright` (macOS arm64/x64, Linux). No manual env-var exports are required when Playwright is installed in local `node_modules`.

For programmatic calls, use `await capture({ spec, root, sourceRoot, shots, themes, chromium, executablePath })` from `capture.mjs`. Each shot and theme gets a fresh headless browser context running on SwiftShader.

The fixture is trusted local HTML, such as a standalone web page or a local export of an Electron renderer. The adapter serves the pinned files from an ephemeral loopback origin. External HTTP requests, WebSockets, and service workers are blocked. The fixture can run its bundled scripts. The capture dialect accepts declarative operations and CSS.

## Configuration

Settings apply in this order, with later values winning:

1. `spec.capture`
2. `spec.capture.themes[theme]`
3. `shot.capture`
4. `shot.capture.themes[theme]`

`source`, `stage`, `query`, `anchors`, and `heroSharpRects` shallow-merge by key. Literal replacement maps also merge by key. Other settings replace the previous value, including step arrays. Set `timeoutMs` to override the 45-second locator timeout. Wait for a visible control before measuring. Shot IDs, theme names, action IDs, and screenshot names use letters, digits, underscores, and hyphens, starting with a letter or digit.

The schema sets `additionalProperties: false` and runtime validation rejects unknown keys loudly with exact key names.

| Setting | JSON value and behavior |
| --- | --- |
| `source` | `{ "path": "fixture.html", "env": "CAPTURE_FIXTURE", "sha256": "<64 hex digits>" }`. A nonempty environment value takes precedence over `path`. Relative paths resolve from `sourceRoot`. The SHA-256 pin is required and checked against the original bytes before replacements. |
| `source.replacements` | Object mapping literal strings to replacement strings. All occurrences are replaced in property order before serving HTML and registered text assets. |
| `source.redactions` | Optional pinned JSON file with the same mapping, referenced by `{path?, env?, sha256}`. Inline replacements take precedence. The release excludes these capture inputs and rejects original literals in runtime text. Use `forbidden` for other private values. |
| `source.assets` | Explicit map of loopback URL paths to pinned `{path?, env?, sha256}` file references. For example, `"/assets/fixture.css"` can map to `{"path":"exports/fixture.css","sha256":"…"}`. Supported extensions are CSS, JS, MJS, JSON, PNG, JPG, JPEG, WebP, SVG, WOFF, WOFF2, and WASM. |
| `source.standard` | Optional provenance label. Defaults to `dom-fixture`. |
| `shot.capture.source: "prebuilt"` | Skip the shot and preserve its existing layers. Use for externally exported layers, including native UI. A resolved theme source of `"prebuilt"` skips that combination. |
| `stage` | Required `{width,height}` in integer CSS pixels. DPR is fixed at 3. |
| `colorScheme`, `query` | Optional browser preference (`"light"`, `"dark"`, or `"no-preference"`) and loopback query parameters (string-valued object). |
| `liveCanvas` | CSS selector for a visible canvas. Capture records its stage rectangle and backing dimensions in `meta.liveCanvas`. Pair it with a shot-level `canvasModule` (for example with `preset: "live-surface"`). |
| `windowRect` | Required locator reference for the window. |
| `panelRect`, `bedRect` | Optional locator references for the foreground crop and its footprint. The panel defaults to the foreground selector, and a lifted bed defaults to the panel. `panelRect.radius` optionally declares a nonnegative corner radius in CSS pixels. |
| `anchors`, `heroSharpRects` | Maps of named locator references. Use `heroSharpRects.control` for the primary control and add other named focus targets as needed. Use `plane: "parent"` or `plane: "elevated"`. If omitted, a target inside the foreground selector uses `"elevated"` and other targets use `"parent"`. |
| `framingCenterUV` | Optional normalized stage point `[u,v]`. Recorded in `meta.framingCenterUV` (defaults to the measured window center). At build time, precedence is: shot-level `cameraCenterUV` → shot-level `framingCenterUV` → `meta.framingCenterUV` → `[0.5, 0.5]`, so reframing a DOM shot only needs `build`, never a re-capture. |
| `setup`, `before`, `after` | Ordered arrays of steps. Setup and before steps run before measurement. After steps run after action sequences and before the commit exposure. |
| `opening` | Optional steps after setup. Capture the full initial layout here, then use `before` to expose the interactive subject. Set shot-level `activeFrames: [start,end]` to display the new layout in that interval. Switch only while seated. For flat plates, `after` captures a full-stage commit switched at 50% of commit progress. |
| `triggerRect`, `modalRect` | Required locator references for modal motion. Capture measures the visible trigger during `opening` and the open panel after `before`. Set `modalRect.radius` for a known panel corner radius in CSS pixels. |
| `foreground` | Optional `{selector, steps?, alpha?, opacity?}`. Steps run after the clean parent exposure. Set `alpha: true` to isolate the foreground selector and capture transparent surroundings. `opacity` is a 0–1 compositor hint stored as `foregroundOpacity` in metadata. Source pixels retain their captured opacity. |
| `bed` | With a foreground, the default hides the foreground selector and its descendants for the parent exposure while preserving layout. Supply `{hide?, steps?, restore?, color?}` to choose a different locator, run temporary parent setup and restoration, or cover the measured bed with a solid CSS color. `hide: false` keeps elements visible during parent capture. Use `bed: false` for an anchored overlay whose parent plate stays intact. |
| `actions` | Ordered array of `{id, selector, intervalMs?, before?, frames}`. Each frame is a step array, including `[]` for an immediate exposure. The clip is measured before that action's `before` steps and reused for all frames. `intervalMs` is positive playback timing metadata, default 48. Use wait steps to control capture timing. |
| `semantics` | Optional descriptive JSON object copied into metadata. |

A locator reference is a selector string or an object with `selector` and, where applicable, `plane` or `radius`. Use unique locators with positive bounds entirely inside the stage. The foreground selector identifies the subject for hiding and alpha isolation. The panel selector identifies the fixed pixel crop, so it can include padding around the subject.

## Dense forms

Never flatten tilt, spin, or roll to fit a wide form. Capture a taller native state if the app clips lower controls, then change the framing center and zoom (or run `fit --write`). Set shot-level `"subject":"dense-form"` and measure `anchors.activeRegion` in the DOM or native recipe. DOM forms with three or more visible fields also trigger this check. Include the related inputs and action, spanning at least `1.5` control heights and less than `95%` of the panel area. Keep the individual target in `heroSharpRects.control`.

## Text sweep

Use a single soft reflection across a complete label or phrase on uniform paper. Measure from the first visible stroke to the last, including internal spaces. Keep the whole line in focus (`focusRowAlign: 0.95`). Leave a quiet hold after the light clears it.

```json
{"mode":"text-sweep","beats":[34,92,106,120],"angle":118,"width":0.34,"strength":0.73,"softness":0.91}
```

Set this object as shot-level `emphasis` (or use `"preset": "text-sheen"`). The increasing frames within `0–143` mark pass start, pass end, release start, and off. The sheen fades before the hold and travels continuously across spaces. The shader measures paper and ink from the source. Bright strokes get a fixed, slightly lower resting exposure so the highlight has room to rise. Dark strokes catch the light against a lighter background. Only the lettering changes during the pass. Set Shine to zero to compare the original ink.

Review the still before the pass, the first word, a space, the last word, and the hold. Then watch at speed. Reject any dimming of the whole phrase, bright jump at the end, visible mask edge, overlapping caption, or light that restarts at a space. Use a single word only when the label itself is one word.

`angle` is in degrees from `115` to `125` (default `118`). `width` is a fraction of the whole phrase from `0.12` to `0.85`. `strength` ranges from `0` to `1` and `softness` from `0.1` to `1`. Defaults are `118`, `0.34`, `0.73`, and `0.91`. Text sheen shifts OKLab `L` alone, shortening the shift at the sRGB gamut boundary. For native plates use `textInk` in the recipe. This single-image estimate uses ink contrast; upscaling cannot produce a measured matte. The builder checks for nearby same-color ink outside the box. Inspect the full line in motion, including any separated spans or wide spaces this check might miss.

Point `capture.heroSharpRects.control` at the element containing the label in the state exposed by `before`. Capture measures trimmed DOM text with Range geometry and skips hidden text, SVGs, images, image roles, and `aria-hidden="true"` content. `meta.textInkRect` records the logical text bounds. `meta.textRect` adds `1.5` CSS pixels on each side. Both use stage-normalized `{x,y,w,h,plane}` with the control's `parent` or `elevated` plane. Empty text, multiple lines, an isolated span beside words in the same label, and overlap with an excluded icon fail capture. Scope the selector to one label. CSS-generated content and raster labels have no DOM text Range. Prebuilt DOM layers must supply both boxes and the registered `no-ink.png` exposure. Capture takes the same 3× plate twice with only the text ranges hidden on the second pass. Freeze animation, carets, and data first. Changes outside the phrase or nonuniform paper under the strokes fail registration. The player embeds the cropped difference mask; the second plate stays in scratch.

## Modal motion

Use a persistent plate with an opening exposure and an active frame interval (or start from `"preset": "popover-bloom"`). For example, set `modal` to:

```json
{"trigger":[1,6,9,15],"enter":[10,26],"exit":[103,119],"scale":0.955,"offsetY":10,"commit":"cut"}
```

The four trigger beats mark attack start, peak, release start, and off. The entrance and exit pairs control their respective transitions. Allow about 16–17 reference frames each for bloom and dismissal. `scale` is the starting panel scale and `offsetY` is in CSS pixels.

Point `capture.triggerRect` at the native opening control. In `capture.before`, open the panel and wait for its native entrance to settle before measurement. Point `capture.modalRect` at the panel itself. Capture writes `opening.png`, `parent.png`, and the exact stage-normalized `meta.triggerRect` and `meta.modalRect` with `plane: "parent"`. Prebuilt layers must supply those boxes and set `meta.opening: true`. Capture panel interactions and the closed destination as two single-frame, full-window actions in that order. For actions named `select` and `open`, the following shot-level configuration starts selection at frame `52` and reveals the destination during dismissal:

```json
{
  "preset": "popover-bloom",
  "persistentPlate": true,
  "activeFrames": [10, 119],
  "modal": {"trigger":[1,6,9,15],"enter":[10,26],"exit":[103,119],"scale":0.955,"offsetY":10,"commit":"cut"},
  "sequences": {"select":{"alpha":[52,104]},"open":{"alpha":[104,123]}},
  "emphasis": {"mode":"text-sweep","beats":[56,82,96,103]}
}
```

The two alpha intervals must meet at the commit frame, inside the exit. The second ends when the destination starts fading back to the opening. When a label changes width, `"commit":"cut"` prevents overlapping glyphs: the destination replaces the opening at `104` and returns at `123`. The menu still moves and fades. The default is `"blend"`. Finish any text sweep before dismissal starts. Include the press, entrance, commit, and exit in `frames`. The renderer records sampled poses in `telemetry` separately from the quarter-frame validation count.

## Steps

Each entry is an object with an `op` string.

| `op` | Fields |
| --- | --- |
| `click`, `hover` | `selector` |
| `press` | `key`, optional `selector` (presses on the page keyboard when omitted) |
| `fill` | `selector`, string `value` |
| `select` | `selector`, option `value` or array of option values |
| `wait` | At least one of `selector` and nonnegative `ms`. Optional locator `state` is `attached`, `detached`, `visible` (default), or `hidden`. |
| `css` | `css` stylesheet text, applied for the rest of the capture unless later CSS overrides it |
| `attribute` | `selector`, `name`, and string `value` or `null` to remove it. Supported names are `data-*`, `aria-*`, `class`, `role`, `dir`, `lang`, and `hidden`. |
| `screenshot` | `name`, optional `selector`. Saves `actions/<name>.png` at 3×. Omit the selector for the full stage. |

## Example shot

This shot uses global source, stage, and window settings. It captures an empty bed and a lifted card, a separate button change on the parent, and a committed card in the same crop as the initial foreground. All bed colors use OKLab.

```json
{
  "id": "card",
  "title": "Apply changes",
  "preset": "surface-lift",
  "move": { "name": "push", "travel": [0.02, 0.01, 0.3], "beats": [8, 65, 110, 143] },
  "commit": { "beats": [60, 114], "returnFade": 14 },
  "capture": {
    "panelRect": { "selector": "#card", "radius": 8 },
    "bedRect": "#card-slot",
    "bed": { "color": "oklab(89% 0 -0.004)" },
    "foreground": { "selector": "#card" },
    "anchors": {
      "establish": "#card-slot",
      "target": { "selector": "#apply", "plane": "elevated" }
    },
    "heroSharpRects": {
      "control": { "selector": "#apply", "plane": "elevated" }
    },
    "actions": [
      {
        "id": "toggle",
        "selector": "#mode",
        "intervalMs": 80,
        "frames": [[], [{ "op": "click", "selector": "#mode" }]]
      }
    ],
    "after": [
      { "op": "click", "selector": "#apply" },
      { "op": "wait", "selector": "[data-state='applied']" }
    ],
    "themes": {
      "night": {
        "colorScheme": "dark",
        "query": { "appearance": "dark" },
        "bed": { "color": "oklab(28% 0 -0.006)" }
      }
    }
  }
}
```

## Output

Each successful combination replaces its owned `.smoke-tmp/<version>/site/layers/<id>/<theme>/` directory with a complete capture. Keep externally managed directories marked as prebuilt and serialize calls that target the same combination.

- `parent.png` is the full stage.
- `foreground.png` and `state-commit.png` are emitted for a foreground and use the same 3× panel crop. A parent-only shot with `after` steps emits a full-stage `state-commit.png`.
- `actions/<id>-NN.png` contains sequence frames. They share a fixed crop and appear in order in `meta.json` as `actions[].files`.
- `meta.json` records source provenance, stage, `windowRect`, optional panel and bed geometry, `framingCenterUV`, `anchors`, and `heroSharpRects`. Rectangles use stage-normalized `{x,y,w,h}` on both planes. Panel, bed, and action clips use outward-rounded CSS pixel bounds so the metadata matches the 3× PNG extents.

## Multi-file apps

The loopback server serves the pinned HTML at `/` and **only** the paths in `source.assets`. A sibling file on disk is invisible until registered. Apply literal replacements to UTF-8 HTML, scripts, CSS, JSON, and SVG. The server rejects residual configured literals in text and exact byte matches in binary assets before serving any file. Review encoded strings, metadata, and visible pixels separately. Use OKLab (`oklab(...)`) for injected CSS and bed colors. Named colors, alternate color functions, hex, and priority overrides fail even in variable fallbacks.

Pin scripts, CSS, imported modules, SVGs, fonts, and other nested dependencies by their original bytes. For a stylesheet at `/styles/main.css` that requests `../fonts/body.woff2`, register the resolved path `/fonts/body.woff2`.

```json
{
  "source": {
    "path": "index.html",
    "sha256": "<HTML digest>",
    "assets": {
      "/styles/main.css": { "path": "styles/main.css", "sha256": "<CSS digest>" },
      "/app.js": { "path": "app.js", "sha256": "<script digest>" },
      "/mark.svg": { "path": "mark.svg", "sha256": "<image digest>" },
      "/fonts/body.woff2": { "path": "fonts/body.woff2", "sha256": "<font digest>" }
    }
  }
}
```

Compute each digest with `shasum -a 256 FILE` or `sha256sum FILE`. Update the corresponding pin after an intentional edit and repeat capture. Wait for a ready marker set by the app once its fonts and data have settled. The server returns 404 for unknown resources, so a page can look incomplete even if its main locator resolves.

## Changing height

For a card or dialog that reflows, crossfading two different layouts can briefly show duplicate text. Use a full-window action on a persistent plate. Set `sequences.change.alpha` to `[60,60]` for a discrete cut at frame `60` with reset at frame `143`. Use `[60,114]` to cut back earlier, or four beats such as `[52,60,108,114]` to fade a stable overlay in and out. For end-of-loop smoothness on committed states, configure `commit.beats: [on, off]` with `commit.returnFade` (`1..40`, `off + returnFade <= 143`). The special `modal` transition has its own two ordered action intervals and requires a fixed face during dismissal.

A `surfaceLift` panel uses one fixed crop. Match its height to the visible content throughout travel. If the height changes, swap natural layouts while seated and lift only the matching state. Check the empty bed for residual text, padding, and clipped rows.

## Native window details on macOS

Use macOS 14 or newer with Command Line Tools. Work in a private scratch directory. The `native` helper caches its compiled binary by SHA-256 of `native.m` so subsequent calls start immediately.

First inspect geometry safely without capturing a pixel or leaking window titles:

```sh
node macroframe.mjs native --inspect --app /Applications/Example.app
node macroframe.mjs native --inspect --input reference.png
```

`--inspect` prints non-sensitive JSON containing `windowPixelDimensions`, `logicalDimensions`, and `dpr`.

The region plan contains the exact window pixel dimensions and top-left pixel crops:

```json
{"width":2400,"height":1500,"areas":[{"name":"control","rect":[240,100,360,72]}]}
```

1. Run `native --input reference.png --spec regions.json --out review` on a trusted local reference. To review new regions from an open app, use `--app BUNDLE` instead of `--input reference.png` and add `--review`. This opt-in mode allows unpinned regions only under `.smoke-tmp/`. Inspect each output at full resolution. Exclude account details, document text, notifications, and codes.
2. Add each printed PNG digest as `sha256` on the matching area. Keep these pins private if the inputs are sensitive.
3. Use `native --app BUNDLE --spec regions.json --out checked` with an already open app and screen recording access. The helper reads a single window in memory without activating it or sending input. It refuses missing pins, ambiguous windows, changed dimensions, or changed PNG bytes. Recheck the reference if the UI changes.

Pass the filesystem path of the open app bundle to `--app`, for example `--app /Applications/Example.app`. Choose a fresh output directory such as `.smoke-tmp/take-1/review`. The tool creates missing parents. A pinned crop checks equality with the reviewed image. Review is still required to decide whether those pixels are safe to share.

To inspect change over time, add `"samples": 12` to a single-area window review plan. A burst accepts up to `60` samples. The unpaced deadline is `15` seconds. For paced capture, add a whole-number `intervalMs` such as `150`. The requested span must be under `30` seconds. The clock skips missed slots. Each filename records the index and elapsed time at delivery. A timeout can leave partial crops. These samples contain no pointer or audio.

Use `"receipt": true` on a window review for a private `review-receipt.json`. A completed take records app bundle ID, window dimensions, sample index, delivery time, crop geometry, and SHA-256. Inspect every chosen frame and its metadata before copying any pixels out of scratch. The receipt lets you match files to a take. Check permission to share them separately.

## Native crop recipes

Scaffold a pinned 3:2 `recipe.json` directly from a reviewed directory with `native-recipe`:

```sh
node macroframe.mjs native-recipe \
  --dir .smoke-tmp/take-1/review \
  --out plates/recipe.json \
  --bundle org.example.Editor \
  --appearance dark \
  --dpr 2 \
  --window 2400x1500 \
  --rect 240,100,1200,800
```

`native-recipe` auto-reads `review-receipt.json`, hashes every PNG, and prints the recipe pin for `macroframe.spec.json`.

Use `capture.source` with `{"standard":"native-crops","path":"plates/recipe.json","sha256":"<digest>"}`. Compute or copy the digest after measuring and saving the recipe. Its PNG paths are relative to the recipe.

```json
{
  "schemaVersion": 1,
  "bundleIdentifier": "org.example.Editor",
  "windowPixelDimensions": [2400, 1500],
  "appearance": "dark",
  "dpr": 2,
  "frames": {
    "before": { "path": "before.png", "rect": [240, 100, 1200, 800], "sha256": "<digest>" },
    "after":  { "path": "after.png",  "rect": [240, 100, 1200, 800], "sha256": "<digest>" }
  },
  "parent": "before",
  "commit": "after",
  "heroSharpRects": { "control": [512, 364, 176, 72] },
  "anchors": { "icon": [523, 380, 40, 40], "emission": [523, 380, 40, 40] }
}
```

Run `capture` to import. It uses the recorded files without reopening the apps. `build` repeats the derivation and checks the layer bytes. A changed input requires another review, new pins, and another import.

- Give every frame the same 3:2 window crop with integer logical dimensions at the chosen DPR. Use 8-bit, noninterlaced RGB or RGBA PNGs. Frame rectangles are window pixels. All other measurements are physical pixels from the crop's top left, including offsets, radii, and padding. Rectangles use `[x,y,width,height]`. Use `{"rect":[…],"plane":"elevated"}` to attach an anchor to a face.
- `parent` names the base image. Optional `opening` and `commit` name observed states. Use `modal: {trigger, rect, radius}` with the closed opening, open parent, and two actions for hover and result. Put the beat timings on the shot.
- `press: {frame, rect}` measures a pressure patch. With measured parent `ink`, naming the parent frame compresses its strokes in place. Name a separate exposure to show a captured pressed state.
- `actions` contains `{id, frames, rect?}` entries. For a burst, add `sample` and `deliveryMs` from the receipt to each frame and set `timed: true` on the action. An optional `offsets` list gives each frame's measured displacement `[dx,dy]` relative to the first. The player aligns adjacent images before it interpolates them. Shot `sequences[id].rewind: [start,end]` returns the clock to its first sample for a loop.
- `paper: [x,y]` samples a uniform surround for `extendEdges`. For text, use `textInk: {rect, pad, plane?}`. Pad both sides evenly by at most two logical pixels. For magnified two-tone details, optional `ink` takes one measurement or a list of up to four. Each has a `rect`, a `paper` point, a `mark` point on solid ink, and optional `radius` from `0.5` to `1.5` source pixels. Start near `0.7` for small type. Set `plane: "elevated"` for a cutout. Compare fine stems and counters at delivery resolution.
- `lift: {rect, radius, clean}` takes a named clean exposure. For a uniform surface, replace `clean` with a measured `sample` point outside the subject. `feather` blends the edge into its surroundings. Alternatively, `isolate: true` transitions to a full sampled bed during separation. Disclose modeled material, reconstructed pointers, interpolation, and editorial lighting.
- The recorded `appearance` controls native lighting. Switching player themes preserves those pixels. For different native appearances, supply separately captured and pinned recipes in `capture.themes`.
