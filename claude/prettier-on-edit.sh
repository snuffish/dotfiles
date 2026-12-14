#!/usr/bin/env bash
# PostToolUse (Edit|Write) hook: formats the edited file with Prettier when its project has a Prettier config.
#
# Runs the project's own node_modules/.bin/prettier (found by walking up from the file), which starts in ~0.1 s.
# The old inline hook ran `npx prettier` twice per edit (~1.5 s each, ~3 s per edit even in repos with no config).
# npx is the fallback only when a Prettier config is found but no local binary is installed.
# Files under ~/.terminal/skills are skipped: sync-skills owns their formatting.
# Generated files are skipped too: */openapi/swagger.json (a dumped API snapshot) and *.gen.* (codegen output).
# Prettier reads .prettierignore only from the session's cwd, so a project's own ignore file does not stop it here.

f=$(jq -r '.tool_input.file_path // empty')
[ -n "$f" ] || exit 0
f=$(realpath "$f" 2>/dev/null || echo "$f")
[ -f "$f" ] || exit 0
case "$f" in "$HOME"/.terminal/skills/* | */openapi/swagger.json | *.gen.*) exit 0 ;; esac

bin="" config=0 dir=$(dirname "$f")
while :; do
  [ -z "$bin" ] && [ -x "$dir/node_modules/.bin/prettier" ] && bin="$dir/node_modules/.bin/prettier"
  if [ "$config" = 0 ]; then
    for c in "$dir"/.prettierrc "$dir"/.prettierrc.* "$dir"/prettier.config.*; do
      [ -e "$c" ] && { config=1; break; }
    done
    [ "$config" = 0 ] && [ -f "$dir/package.json" ] && jq -e 'has("prettier")' "$dir/package.json" >/dev/null 2>&1 && config=1
  fi
  [ -n "$bin" ] && break
  [ "$dir" = / ] && break
  dir=$(dirname "$dir")
done

if [ -n "$bin" ]; then
  run=("$bin")
elif [ "$config" = 1 ]; then
  run=(npx prettier)
else
  exit 0
fi
"${run[@]}" --find-config-path "$f" >/dev/null 2>&1 || exit 0
"${run[@]}" --write --ignore-unknown "$f"
