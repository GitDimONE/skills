# Reading the evidence

A clean Macroframe run checks the schema, captures, framing, focus, pointer travel, and selected rendered poses. Open the files under `.smoke-tmp/<version>/evidence/` before deciding whether the shot communicates the action.

| Study | Inspect | What to look for |
| --- | --- | --- |
| Control commit / modal | Motion strip, `proof-pointer-*.png`, and settled `f96` | A visible press before the outcome, one clean panel through entrance and dismissal (`commit: "cut"` when widths differ), and smooth `returnFade` back to frame `0`. |
| Text sheen | Motion strip and `proof-text-sweep-*.png` | One neutral `118°` OKLab lightness sweep across the full phrase and internal spaces. Resting paper stays still and letters stay crisp (`focusRowAlign: 0.95`). |
| Surface lift | `proof-surface-*.png` and `proof-pointer-*.png` | A uniform recess, solid `thickness` walls, one moving surface, a curved pointer path, and safe cursor+shadow margins in both `pt` and `px`. |
| Live canvas | `proof-canvas-*.png` and `evidence-report.json` | A changing signal with an identical first frame on rewind. The live canvas test compares `13` distinct samples spaced `0.4` reference frames apart. |

## What the checks cover

- **Sampling and motion strips.** The model samples `573` quarter-frame poses per shot and theme, including both endpoints. Evidence and verify render `motion-*.png` with `180` poses every `33⅓ ms` at `192 × 108`. Inspect camera jitter and jerk against the quintic baseline, hold drift, exposure reversals, frame-change variance, and local shimmer.
- **Dual pointer proof (`proof-pointer-*.png`).** Renders **both** source-window margin (`pt`) and projected 16:9 viewport (`1440 × 810`) margin (`px`), including the cursor shadow. Validation requires at least `8 pt` and `8 px`; `fit --write` targets `>= 12 pt` source and `>= 16 px` viewport.
- **Actionable diagnostics.** When `framing` or `validate` fails, the error reports the failing edge (`left|right|top|bottom`), exact `pt`/`px`/percentage measurement, frame number, and a concrete adjustment hint (for example shifting `framingCenterUV` or reducing `zoom`). Because `framingCenterUV` resolves at build time (`cameraCenterUV` → `framingCenterUV` → `meta.framingCenterUV` → `[0.5, 0.5]`), reframe DOM shots by running `build` without re-capturing.
- **Text sweep proof.** Samples eased progress at `0`, `25`, `55`, `85`, and `100` percent. The source-resolution shader must leave every off-mask byte unchanged before optical filtering. Check the advancing centroid and maximum absolute change in OKLab `a` or `b` (under `0.004` after byte quantization). Native checks use estimated support; inspect the actual projected result alongside this test.
- **Loop seam and reduced motion.** Compares frames `0` and `143` (confirming `commit.returnFade` avoids mid-frame snap-backs). Reduced motion—and the `<macroframe-glance>` pre-hydration fallback—must match settled frame `96`. A focus score covers only the anchors you declare.
- **DOM vs native text.** For DOM text, measure a full line including its inline spans. For native text, check the `textInk` box against the source PNG. The nearby-ink test catches missed words, not phrasing.
- **Guides and movies.** For a guided shot, compare the same instant with Guides on and off and check each readout against Code. For movies (`movie.json`), inspect `--preset web` (`1920` wide, CRF `21`, `slow`, High profile) raw vs decoded comparisons, optional WebP/WebM/poster outputs, and synchronized `pass: "split"` (`splitAt`, `dividerPx`) comparisons between `faceOn` and `beauty`.
- **Throughput note.** Fractional sampling at 60 Hz demonstrates seekable deterministic motion; it cannot establish real-time playback speed on a particular device.
- **Trust boundary.** Treat fixtures and canvas modules as trusted code. Pin inputs and inspect rendered pixels even when release text passes redaction checks.

## Layout changes

Compare the frames just before and after a variable-height card or dialog changes. A crossfade can double the labels. On an ordinary full-window action, `alpha: [f, f]` cuts directly to the new state until loop reset. For the dedicated modal transition, keep the face stable and capture the closed destination separately (`modal.commit: "cut"`). A fixed `surfaceLift` crop must match the content height; seat the panel before switching to a taller or shorter layout and inspect both exposed edges.
