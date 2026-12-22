# Macroframe Optical Grammar

Authoritative taste guide for framing, lighting, depth, choreography, and delivery in Macroframe. Pair this manual with [SKILL.md](../../SKILL.md) and [README.md](README.md).

## 1. Subject Selection

Show one unmistakable interaction inside rich, authentic interface context.

- **Include neighborhood context.** Frame surrounding rails, adjacent rows, hairlines, and typographic rhythm so the cropped 3:2 stage reads as a real product surface, never a floating chip or timid tiny crop.
- **One control, one outcome.** Pick a single trigger and a visible state transition (commit, bloom, lift, sheen, or live signal). Move secondary drama out of the beat window.
- **Honor dense forms.** When a form shows three or more visible fields, set `"subject": "dense-form"` and measure `anchors.activeRegion` around the connected inputs and primary action (45–65% of projected frame height, allowed 40–80%). Never flatten camera tilt, spin, or roll just to squeeze a wider layout in.
- **Strip private data before capture.** Redact names, tokens, and document text in the fixture or pin clean native crops. Review pixels, metadata, and OCR separately.

## 2. Oblique Camera Families

One consistent oblique family anchors the set. Mix shots in separate collections only by assigning distinct `cameraGroup` strings. Never drop to face-on inside a beauty shot; reserve Face on (`pass: "split"` or the player toggle) for optical comparison.

| Camera preset | `tiltRxDeg` | `tableSpinDeg` | `camRollDeg` | `aperture` | `focusRowAlign` | `maxBlurPx` | Best fit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `hero-left` | `-48` | `42` | `-16` | `1.85` | `0.42` | `18` | Lifted surfaces, dramatic depth, left-to-right stage sweeps (`keyLight: 0.66`, `extendEdges: true`, `referenceWidth: 1500`, `focusKnee: 0.72`). |
| `hero-right` | `-34` | `-26` | `8` | `1.8` | `0.45` | default | Control commits and popover blooms anchored on the right or upper-right quadrant. |
| `shallow-workbench` | `-38` | `24` | `-6` | `1.8` | `0.35` | `19` | Editorial text sweeps (override `focusRowAlign: 0.95`) and live deterministic canvas surfaces. |

Each `cameraGroup` tolerates up to `6°` tilt, `10°` spin, and `5°` roll spread with matching signs and at least `70%` of each maximum magnitude. Fill `>= 65%` of the 16:9 viewport with the window and keep every empty side margin `<= 16%` across all 573 quarter-frames.

## 3. Lighting and Depth

Shape attention with optical hierarchy rather than heavy overlays.

- **`keyLight` (`0..1`, default `0`).** Adds broad grazing illumination on dark surfaces and gently tempers bright paper while leaving saturated marks untouched. `hero-left` ships at `0.66`; tune conservatively on light themes so paper stays crisp. Disabled in Face on.
- **`aperture` and `focusKnee`.** Drive progressive optical falloff away from the focal band. Keep the active control crisp while letting far edges dissolve into legible context. Scale blur with `referenceWidth` (e.g., `1500`) so radii stay proportional across output widths.
- **`focusRowAlign` (`0..1`).** At `0`, sharpness follows pure radial optical falloff across the angled page. At `1`, sharpness holds steady along a horizontal row. Use `0.35–0.45` for spatial controls and cards, and `0.95` for full-phrase text sweeps so no word drifts soft.
- **`thickness`, `recess`, and `wallSampleUV`.** On `surface-lift` shots (`elevatedZ: 0.08`), give the floating slab solid walls (`thickness: 0.024`, always `< elevatedZ`) and a shaded bed lip (`recess: 0.018`, `<= thickness`). For a uniform material edge, set `wallSampleUV` to a clean opaque point on the lifted face (for example `[0.5, 0.02]`).
- **`extendEdges` and `paper`.** Allow plain uniform margins to bleed beyond the crop only when the edge is clean and solid; inspect for streaks or seams.

## 4. Motion Choreography

Every shot runs on a 24 fps reference clock through frame `143` (default `durationSec: 6.0`, configurable `2..15`). The camera rides a **quintic** ease (`move.beats`: departure, arrival, end of hold, return) so acceleration and deceleration feel weighted with zero abrupt corners.

Follow the five-beat arc:

1. **Approach** (`pointer.approach`, default `[8, 46]`, or `[modal.trigger[2], 46]` when `pointer.trigger` is set): Pointer enters on a curved Bézier path (`pointer.fadeIn` default `[9, 21]`) and settles over the hotspot.
2. **Press** (`pointer.press`, default `[50, 56, 57, 63]`): Attack, peak depression, release, and rest. Pressure always precedes the UI outcome by a few frames so cause and effect read instantly.
3. **Outcome**:
   - *Control commit*: Crisp persistent-plate transition (`commit.beats: [on, off]`).
   - *Popover bloom*: Trigger press (`modal.trigger`), 16–17 frame bloom (`enter`), active panel interaction, 16–17 frame dismissal (`exit`). Use `modal.commit: "cut"` whenever labels change width so glyphs never ghost over one another.
   - *Surface lift*: Lift rises smoothly over its clean bed (`liftBeats: [44, 112, 139]`).
4. **Hold**: Quiet reading beat centered on frame `96` (the accessible static poster and `prefers-reduced-motion` pose). Pointer withdraws via `pointer.exit` (`[63, 95]`) and `pointer.fadeOut` (`[78, 93]`, starting at or after `press[3]`).
5. **Return (`commit.returnFade`)**: Fade committed states cleanly back to the opening frame over `1..40` frames (`off + returnFade <= 143`, e.g., `returnFade: 14`). Avoid mid-frame snap-backs; frame `0` and frame `143` must match cleanly at the loop seam.

## 5. Neutral 118° OKLab Text Sheen

Treat text shine as editorial lighting—never a neon wipe, progress indicator, or card lift.

- **Angle and shape.** Default `angle: 118` (allowed `115–125°`), `width: 0.34`, `strength: 0.73`, `softness: 0.91`, `beats: [34, 92, 106, 120]`.
- **Whole-phrase continuity.** Measure from the first visible glyph through internal spaces to the final glyph. Keep the entire line inside `focusRowAlign: 0.95` and `28–92%` of projected frame width.
- **OKLab lightness only.** Shift `oklab(...)` `L` alone while holding `a` and `b` within `0.004` after byte quantization. Paper and surrounding resting strokes stay motionless.
- **Quiet hold and clean verification.** Finish the sweep before dismissal or loop end. Compare Shine at `0` vs active at the first word, an internal space, the final word, and the hold. Reject missed words, whole-line pulses, rectangular masks, or hard resets.

## 6. Dark and Light Parity

Author both themes from the same framing, beats, and motion grammar whenever the product supports both modes.

- Keep all injected CSS, bed fills, and divider paints strictly in `oklab(...)` (never hex, `rgb`, `hsl`, or named colors). For example, a light recessed bed uses `oklab(89% 0 -0.004)` and a dark bed uses `oklab(28% 0 -0.006)`.
- Tune `keyLight` and beacon strength independently per theme (`beaconStrengthDark` / `beaconStrengthLight`) so bright paper never clips and dark ink never crushes.
- Inspect settled `f96`, the 180-frame motion strip, and pointer clearance in **both** themes before releasing.

## 7. Landing-Page Delivery

Ship two complementary deliverables from the same verified build:

- **Interactive embed (`embed`).** Generates a chromeless `<macroframe-glance>` WebGL2 widget with `macroframe-embed.js` and `embed.html`. It auto-pauses off-screen via `IntersectionObserver`, opens with the `f96` poster, falls back statically under `prefers-reduced-motion`, syncs themes (`dark|light|auto`, `data-theme`, `postMessage`), and supports optional `interactive="replay"`.
- **Web video (`movie --preset web --webp --poster`).** Encodes a `1920`-wide H.264 High-profile MP4 (`CRF 21`, `slow`), optional looping animated WebP, and `f96` poster PNG for lightweight autoplay slots, social cards, and fallback surfaces. Use `pass: "split"` (`splitAt`, `dividerPx`) in an edit file to compare synchronized Face on vs beauty side by side.
