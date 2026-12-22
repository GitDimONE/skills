#!/bin/sh
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 22 is required, but 'node' was not found in PATH." >&2
  exit 1
fi
node_ver="$(node -p 'process.versions.node')"
node_major="$(printf '%s' "$node_ver" | cut -d. -f1)"
if [ "$node_major" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (detected v$node_ver)." >&2
  exit 1
fi

tool_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
skill_dir="$(CDPATH= cd -- "$tool_dir/../.." && pwd)"
dest="${1:-$HOME/.agents/skills/macroframe}"
case "$dest" in
  /*) ;;
  *) dest="$PWD/$dest" ;;
esac

mkdir -p "$dest"
dest="$(CDPATH= cd -- "$dest" && pwd -P)"
installed_tool="$dest/tools/macroframe"
if [ "$(CDPATH= cd -- "$skill_dir" && pwd -P)" != "$dest" ]; then
  mkdir -p "$installed_tool/bin"
  for existing in "$installed_tool/"*.mjs "$installed_tool/"*.html "$installed_tool/"*.md; do
    if [ -f "$existing" ] && [ ! -f "$tool_dir/$(basename "$existing")" ]; then
      rm -f "$existing"
    fi
  done
  cp "$skill_dir/SKILL.md" "$dest/"
  cp "$tool_dir/"*.mjs "$tool_dir/native.m" "$tool_dir/spec.schema.json" "$tool_dir/install.sh" "$installed_tool/"
  for html in "$tool_dir/"*.html; do
    if [ -f "$html" ]; then
      cp "$html" "$installed_tool/"
    fi
  done
  cp "$tool_dir/bin/macroframe.mjs" "$installed_tool/bin/"
  for document in "$tool_dir/"*.md; do
    if [ -f "$document" ]; then
      cp "$document" "$installed_tool/"
    fi
  done
fi

node "$installed_tool/bin/macroframe.mjs" self-test
