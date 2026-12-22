# Text Sheen Example

Self-contained offline **Readiness Check** fixture (`1200×800`, OKLab-only, dark and light themes) framed with quiet surrounding chrome around a completely uniform paper hero band (`#sheen-band`) for clean `text-sweep` difference-matte registration.

## Key selectors

- Window: `#app`
- Uniform paper hero band: `#sheen-band`
- Phrase target: `#phrase` (`Optical focus locked` — plain single-line `<h1>`, outside any button or interactive control)

## 30-second quickstart

Run from this folder with a pinned `macroframe.spec.json` next to `index.html`:

```sh
tool="$HOME/.agents/skills/macroframe/tools/macroframe/bin/macroframe.mjs"

node "$tool" capture
node "$tool" fit --write
node "$tool" build
node "$tool" evidence --posters
node "$tool" verify
node "$tool" embed --out dist/glance
printf '{"cuts":[{"scene":"readiness","theme":"dark"}]}\n' > .smoke-tmp/edit.json
node "$tool" movie --edit .smoke-tmp/edit.json --out dist/video --preset web --webp --poster
```

Preview either theme directly in a browser by appending `?appearance=dark` or `?appearance=light`.
