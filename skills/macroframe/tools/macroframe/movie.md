# Offline movies

Run `build` first. Use the [same Playwright and shell setup](README.md) and put FFmpeg with libx264 and ffprobe on PATH. Put `libvpx-vp9` support in FFmpeg for `--webm`, and `img2webp` / `cwebp` for animated WebP and WebP posters (falls back to FFmpeg `libwebp_anim` for animated WebP if `img2webp` is absent). The exporter checks the build, opens the player in an isolated headless shell and streams its WebGL canvas through a temporary loopback socket to FFmpeg. Use trusted local projects. Movie exports leave the static site and verification receipt unchanged.

Save an edit alongside the spec. Each scene names a shot in the build.

```json
{
  "cuts": [
    {"scene":"save","theme":"light","start":8,"end":80,"duration":3},
    {"scene":"save","theme":"light","start":80,"end":120,"duration":2,"ramp":[1,0.5]}
  ]
}
```

Source `start` and `end` use the player's 24 Hz frame units, defaulting to 0 and 144. The end is exclusive. Fractional seeks hold the final pose at 143. Specify `duration` in seconds or `speed` as an average rate multiplier (default 1); shots with a custom `durationSec` scale default cut lengths proportionally. Each cut rounds to the nearest 60 Hz frame. For a freeze, use equal endpoints and a duration. A `ramp` pair gives relative initial and final speeds. The exporter integrates constant acceleration over that span. Set `lesson` to true to include the [player guides](README.md#lens-guides-and-playback-api).

```sh
node "$tool" movie --edit edit.json --out .smoke-tmp/check --width 960 \
  --range 174:186 --stills 179,180 --parity 179,180

node "$tool" movie --edit edit.json --out .smoke-tmp/poses \
  --stills-only --stills 20,170,240 --parity 170

node "$tool" movie --edit edit.json --out .smoke-tmp/film \
  --audio mix.wav --stills 20,170,240 --parity 20,170,240

node "$tool" movie --edit edit.json --out .smoke-tmp/web \
  --preset web --webp --webm --poster
```

- Use a new output directory each time. Ranges and sample lists use absolute, zero-based film frames at 60 Hz. The range end is exclusive. Keep selected frames inside the range.
- `--preset master` (default) targets 3840 × 2160, CRF 15 and x264 preset `veryfast`. `--preset web` targets 1920 × 1080, CRF 21, x264 preset `slow` and profile `high` for smaller streaming files. Override defaults with `--width`, `--crf` (0–51) and `--encoder-preset` (`ultrafast` through `veryslow`). Preview widths must be multiples of 32 from 320 to 3840. Apple Silicon defaults to ANGLE Metal. Other hosts default to SwiftShader. Pin `--renderer metal` or `--renderer swiftshader` to reproduce a check.
- Audio is optional. Supply a mono or stereo 48 kHz PCM WAV mixed against the full edit. Ranges trim the mix at 800 samples per film frame. The MP4 uses AAC, H.264, limited-range 4:2:0, BT.709 primaries and matrix, and the player's sRGB transfer.
- `--webp` writes `movie.webp` (every third frame at 20 fps, 50 ms delay, lossy q80). `--webm` writes `movie.webm` (VP9 CRF 30, BT.709/sRGB filter pipeline). Neither flag can be combined with `--stills-only` or `--raw`.
- `--poster` captures the rendered frame whose source position is closest to frame 96 (preferring the earliest cut on ties) and writes `poster.png` plus `poster.webp` when `cwebp` is available.
- `--stills` writes lossless sRGB PNGs. `--stills-only` skips encoding and visits just the selected frames. `--parity` reloads the player, seeks in reverse order and requires matching pose telemetry and exact pixels between the player's PNG and the raw encoder input.
- `movie.json` includes digests, cut timing, renderer, sample hashes, stream checks and optional `webp`, `webm` and `poster` metadata. For encoded parity frames it also reports RGB mean absolute error in 8-bit values and PSNR in dB (null for zero error). Inspect lossy video independently. A failed run can leave partial output.

Run `node --test movie.test.mjs` in the tool directory. Set `MACROFRAME_MOVIE_TEST` to an existing project scratch directory to include the synthetic WebGL and audio test.

## Passes and lens keys

Set a cut's `pass` to `beauty` (default), `faceOn`, `focusMap` or `split`. To compare the same action, give both cuts identical source timing. Only the beauty pass supports guides. Face on switches off tilt, defocus, lift, shine and key light.

The `split` pass renders `faceOn` on the left and `beauty` on the right of a vertical splice in a single frame. Configure the cut with optional `splitAt` (0.1–0.9, default `0.5`) and integer `dividerPx` (0–8, default `0` for no hairline). Parity checks independently decode both passes and verify exact pixel identity after compositing.

```json
{"cuts":[{"scene":"save","theme":"light","duration":2,"lens":[
  {"at":0,"tiltRxDeg":-18,"zoom":1.5,"aperture":0.25},
  {"at":84,"tiltRxDeg":-48,"zoom":2.1,"aperture":1.8}
]}]}
```

Lens keys start at output frame zero **within each cut**. Use increasing integer frames and the same fields at every key. The lens eases between keys and holds the last value. The source clock still follows `start`, `end` and `ramp`.

| Field | Units and range |
| --- | --- |
| `tiltRxDeg`, `tableSpinDeg`, `camRollDeg` | Degrees, ±85 for tilt and ±180 for spin and roll |
| `centerX`, `centerY` | Paired stage coordinates from 0 to 1 before drift and offsets |
| `zoom`, `aperture`, `elevatedZ` | 0.5–5, 0–8 and 0–0.35 respectively |
| `keyLight`, `focusRowAlign`, `shine` | 0–1. Shine needs a measured text sweep |
| `focusX`, `focusY`, optional `focusLift` | A paired stage point overrides the focus track. Height varies from bed (0) to moving face (1) |

These are authored compositions. The player’s interactive zoom clamp and the original framing audit cover the study. Inspect the alternate framing separately, especially pointer clearance and edges. To reproduce a key in the player, pass the numeric fields without `at` as the second argument to `stage.setFrame(sourceFrame, lens)`. The next one-argument seek restores the study lens.

For a lossless compositor input, add `--raw` without audio or `--stills-only`. The exporter writes `frames.rgba` instead of an MP4. Each frame has `width × height × 4` bytes, sRGB RGBA8, bottom row first, starting at the range's first frame. Allow 33,177,600 bytes per UHD frame. Use `--range` for short sections and `--parity` to check exact pixels.
