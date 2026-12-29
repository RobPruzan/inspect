#!/bin/bash
# Builds the pushed code from a clean clone and publishes it. Usage: scripts/release.sh "what changed"
set -e
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT
git clone -q https://github.com/RobPruzan/inspect.git "$D/inspect"; cd "$D/inspect"
"${BUN:-bun}" install --frozen-lockfile | tail -1
node_modules/.bin/bun scripts/build.ts
codesign -v dist/inspect
V=$(./dist/inspect --version); T=inspect-$V-darwin-arm64.tar.gz
tar -czf "$T" -C dist inspect; shasum -a 256 "$T" > "$T.sha256"
printf '<!-- fixme: placeholder copy -->\n%s\n' "$1" > notes.md
gh release create "v$V" "$T" "$T.sha256" --target "$(git rev-parse HEAD)" --title "v$V" --notes-file notes.md
