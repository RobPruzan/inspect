#!/bin/bash
# Builds, then runs every check side by side. Needs testingterm. Screenshots go to /tmp/inspect-shots.
cd "$(dirname "$0")/.." || exit 1
LOGS=$(mktemp -d); rm -rf /tmp/inspect-shots; mkdir -p /tmp/inspect-shots
node_modules/.bin/bun scripts/build.ts || exit 1
start() { ( "${@:2}" > "$LOGS/$1.log" 2>&1 < /dev/null; echo $? > "$LOGS/$1.exit" ) & }
start types node_modules/.bin/tsc --noEmit
start model node_modules/.bin/bun test test/model.test.ts
APP="memory cpu tree focus small quits resume"
for t in $APP; do start "$t" testingterm run test/app.test.mjs --grep "$t"; done
for _ in $(seq 60); do [ "$(ls "$LOGS"/*.exit 2>/dev/null | wc -l)" -eq 9 ] && break; sleep 1; done
bad=0
for t in types model $APP; do
  code=$(cat "$LOGS/$t.exit" 2>/dev/null || echo stuck)
  echo "$t: $code"
  [ "$code" = 0 ] || { bad=1; tail -30 "$LOGS/$t.log"; }
done
exit $bad
