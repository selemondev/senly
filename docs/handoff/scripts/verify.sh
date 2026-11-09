#!/bin/bash
# usage: verify.sh <label> [maxWorkers]
export PATH="$HOME/.local/bin:$HOME/.local/container-tools/bin:$PATH"
export TURBO_CACHE_DIR=/Users/brahanus/Desktop/senly/.turbo/cache
WT=/Users/brahanus/Desktop/senly-wt/integration
OUT="$HOME/.cache/senly-launch-hunt/runs"
LABEL="$1"
WORKERS="${2:-5}"
mkdir -p "$OUT"
cd "$WT" || exit 2
START=$(date +%s)
colima status >/dev/null 2>&1 || colima start >/dev/null 2>&1
bun install --frozen-lockfile >/dev/null 2>&1
bunx turbo build --filter='./packages/*' --ui=stream >"$OUT/$LABEL.build.log" 2>&1
echo "build=$?"
bun run lint >"$OUT/$LABEL.lint.log" 2>&1
echo "lint=$? ($(grep -cE ': error ' "$OUT/$LABEL.lint.log") errors)"
bun run format:check >"$OUT/$LABEL.format.log" 2>&1
echo "format=$?"
bun run typecheck >"$OUT/$LABEL.typecheck.log" 2>&1
echo "typecheck=$?"
bunx tsc --noEmit >"$OUT/$LABEL.tsc.log" 2>&1
echo "tsc_noemit=$?"
bunx turbo run check-types --ui=stream >"$OUT/$LABEL.checktypes.log" 2>&1
echo "check_types=$? ($(grep -cE 'error TS' "$OUT/$LABEL.checktypes.log") TS errors)"
bunx vitest run --project root --maxWorkers="$WORKERS" --reporter=json --outputFile="$OUT/$LABEL.vitest.json" --silent >"$OUT/$LABEL.vitest.log" 2>&1
echo "vitest=$?"
docker ps -aq | xargs -r docker rm -fv >/dev/null 2>&1
docker volume prune -af >/dev/null 2>&1
echo "seconds=$(( $(date +%s) - START ))"
