---
name: macroframe
description: Turn a local HTML page or macOS window capture into a short UI demo. Use when the user wants a landing page animation, a close-up of a button press or popover, a text sheen, a WebGL2 embed, or an MP4 or WebP loop of a product interaction.
---

# Macroframe

Show one action and its result. For example, follow the pointer to **Deploy release**, then hold on **Live in production** long enough to read it. Keep enough of the surrounding interface visible to explain what changed.

## Check the request

1. Identify the source, the control or phrase to highlight, and the final state. Split a walkthrough into individual shots. For a continuous screen recording, use a recorder.
2. Use a trusted local HTML export or reviewed macOS crops. Keep private data out of the frame. If the source is missing, ask for it. Label any practice fixture as a sample.
3. Choose the output. Use an embed for theme switching and replay, standalone HTML for offline review, or a movie for fixed playback.

## Choose a shot

Read the [camera and motion guide](tools/macroframe/GRAMMAR.md) before authoring. Use the [preset reference](tools/macroframe/README.md#presets) for camera angles and timing.

| What changes | Preset |
| --- | --- |
| A button press updates a status | `control-commit` |
| A menu opens, a choice applies, and the menu closes | `popover-bloom` |
| A card rises above its surroundings | `surface-lift` |
| Light passes across a phrase | `text-sheen` |
| A canvas keeps drawing during the shot | `live-surface` |

## Prepare the source

Use Node.js 22+. Locate `tools/macroframe/bin/macroframe.mjs` relative to this file. The commands below assume the default shell installer location. For a project install, set `tool` to the absolute path inside the installed skill.

```sh
tool="$HOME/.agents/skills/macroframe/tools/macroframe/bin/macroframe.mjs"
node "$tool" self-test
```

Follow [setup](tools/macroframe/README.md#setup) for Playwright and its matching headless shell. Work in a separate directory for each project.

- **HTML** — Start from the [example spec](tools/macroframe/README.md#project-files). Pin the source digest, measure the window and focus targets, and describe the real interaction with the [capture operations](tools/macroframe/CAPTURE.md). Check keys against the [schema](tools/macroframe/spec.schema.json).
- **macOS** — [Inspect the window and review crops](tools/macroframe/CAPTURE.md#native-window-details-on-macos) in private scratch space. [Pin the approved crops](tools/macroframe/CAPTURE.md#native-crop-recipes) with `native-recipe` before capture.
- **Practice** — Run `node "$tool" init --preset control-commit --fixture --out ./study` to generate a sample project.

## Build and verify

Run from the directory containing `macroframe.spec.json` (`cd ./study` for the sample). Review the spec before `fit --write`, which updates framing and pointer travel.

```sh
node "$tool" capture
node "$tool" fit --write
node "$tool" build
node "$tool" evidence --posters
node "$tool" verify
```

## Review the shot

Inspect the [visual evidence](tools/macroframe/TOOL-EVALUATION.md) in `.smoke-tmp/<version>/evidence/` even when automated checks pass.

- **Framing** — Check frame 96 in both themes. Keep type crisp and the surrounding interface visible. Aim for at least 65% window coverage and at most 16% side margins. Adjust `framingCenterUV` or `cameraCenterUV` and rebuild without recapturing DOM layers.
- **Camera** — Keep one oblique angle per `cameraGroup`. For three or more visible fields, use `subject: "dense-form"` and measure `anchors.activeRegion`. Preserve tilt, spin and roll.
- **Motion** — Inspect `motion-*.png` for a smooth approach, press, outcome, hold and fade back. Use quintic easing. Check for shimmer, doubled glyphs and a jump from frame 143 to 0. Reduced motion should match frame 96.
- **Pointer** — Check `proof-pointer-*.png`. Aim for 12 pt of clearance in the source and 16 px in the 16:9 viewport. The minimums are 8 pt and 8 px.
- **Text sheen** — Use `focusRowAlign: 0.95` and one neutral 118° OKLab lightness sweep. Compare `proof-text-sweep-*.png` with Shine set to zero. Check the first word, spaces, final word and hold. Use only `oklab(...)` for injected CSS and backgrounds.

## Deliver

Run only the command for the requested output. For movies, [create an edit file](tools/macroframe/movie.md) using the actual shot IDs and themes first.

| Output | Command |
| --- | --- |
| [WebGL2 embed](tools/macroframe/README.md#embed-widget-macroframe-glance) | `node "$tool" embed --out ./dist-embed` |
| Standalone player | `node "$tool" offline --out study.html` |
| MP4, animated WebP and poster | `node "$tool" movie --edit edit.json --out ./dist-movie --preset web --webp --poster` |

Return the output paths, the checks you ran, and any unresolved visual issues.
