# Control Press Example

Self-contained offline **Release Pipeline** fixture (`1200×800`, OKLab-only, dark and light themes) demonstrating a crisp primary button press (`#deploy-btn`), semantic status transition (`#status-pill`), and zero-shift confirmation reveal (`#outcome-banner`).

## Key selectors

- Window: `#app`
- Primary control: `#deploy-btn` (`Deploy release` → `Deployed`)
- Status response: `#status-pill` (`Staged` → `Live in production`)
- Context card: `#deploy-card`
- Header breadcrumb: `#header-crumb`
- Release metric: `#metric-state` (`v2.4.0 · Pending` → `v2.4.0 · Healthy`)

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
printf '{"cuts":[{"scene":"deploy","theme":"dark"}]}\n' > .smoke-tmp/edit.json
node "$tool" movie --edit .smoke-tmp/edit.json --out dist/video --preset web --webp --poster
```

Preview either theme directly in a browser by appending `?appearance=dark` or `?appearance=light`.
