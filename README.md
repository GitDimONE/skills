# Agent skills

[![Macroframe on skills.sh](https://img.shields.io/badge/skills.sh-macroframe-111111)](https://skills.sh/gitdimone/skills/macroframe)

[**Macroframe**](skills/macroframe/SKILL.md) turns one web or macOS interaction into a short, angled close-up for a landing page or product demo. Start with a local HTML page or reviewed window captures. Get an interactive WebGL2 embed, a standalone HTML file, or a video loop with a poster.

[Install](#install) · [Examples](#examples) · [Agent instructions](skills/macroframe/SKILL.md) · [CLI reference](skills/macroframe/tools/macroframe/README.md#cli-workflow) · [MIT license](LICENSE)

## Install

You need Node.js 22+ and Git access to this repository. Run this in your project and choose your agent and install location.

```sh
npx skills add GitDimONE/skills --skill macroframe
```

<details>
<summary>Install from a local checkout or inspect the code first</summary>

Read the [skill instructions](skills/macroframe/SKILL.md), [installer](skills/macroframe/tools/macroframe/install.sh), and [CLI entry point](skills/macroframe/tools/macroframe/bin/macroframe.mjs). From the repository root, run

```sh
sh skills/macroframe/tools/macroframe/install.sh
```

This installs or updates `~/.agents/skills/macroframe` and runs the self-test without opening a browser. To test the checkout without installing, run `node skills/macroframe/tools/macroframe/bin/macroframe.mjs self-test`.

</details>

## Ask your agent

> Use Macroframe on `./dist/billing.html`. Show the pointer pressing **Upgrade plan** and move focus to the confirmation badge. Make a light and dark landing page embed. Check that reduced motion shows the confirmation.

A good shot shows one change the viewer can recognize. For a longer walkthrough, plan a separate shot for each action.

| Task | What you need |
| --- | --- |
| Capture HTML, check playback or render frames | [Playwright and Chromium headless shell](skills/macroframe/tools/macroframe/README.md#setup) |
| Capture a Mac window | [macOS 14+ and Command Line Tools](skills/macroframe/tools/macroframe/CAPTURE.md#native-window-details-on-macos) |
| Export MP4, WebM or WebP | [FFmpeg, ffprobe and format-specific tools](skills/macroframe/tools/macroframe/movie.md) |

## Examples

![Synchronized face-on view on the left and oblique optical view on the right, generated natively with macroframe movie pass split.](docs/media/split-compare.webp)

The same interaction plays on both sides. The left shows the original view. The right shows how the camera angle and focus change what you see.

### Four ways to show an interaction

| Control commit | Popover bloom |
| :---: | :---: |
| ![Pointer presses Deploy release and brings the committed state into focus.](docs/media/control-commit.webp) | ![Environment switcher popover opens, selects Preview, and applies the change.](docs/media/popover-bloom.webp) |
| **Surface lift** | **Text sheen** |
| ![Latency card lifts off its bed with solid edge walls and updates P99 metrics.](docs/media/surface-lift.webp) | ![Neutral OKLab lightness reflection sweeps across a single headline.](docs/media/text-sheen.webp) |

**[Watch `control-commit.mp4` (`--preset web`)](docs/media/control-commit.mp4)** · [Poster (`control-commit-poster.webp`)](docs/media/control-commit-poster.webp)

## Try a local example

Each example includes HTML and a complete `macroframe.spec.json`. Follow the instructions in its folder.

- [Deploy a release](examples/control-press/) shows a button press and the status changing from **Staged** to **Live in production**.
- [Highlight a headline](examples/text-sheen/) moves a band of light across a phrase.

## Build your own

Start with the [capture guide](skills/macroframe/tools/macroframe/CAPTURE.md) and [spec schema](skills/macroframe/tools/macroframe/spec.schema.json). Use the [camera and motion guide](skills/macroframe/tools/macroframe/GRAMMAR.md) to frame the shot, then [review the evidence](skills/macroframe/tools/macroframe/TOOL-EVALUATION.md) before you [embed the player](skills/macroframe/tools/macroframe/README.md#embed-widget-macroframe-glance) or [export a movie](skills/macroframe/tools/macroframe/movie.md).
