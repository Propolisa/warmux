#!/usr/bin/env bash
# Builds the wasm engine and its data packs into web/public/engine/:
#   warmux.js (ES module, `createWarmux`), warmux.wasm, <pack>.{js,js.metadata,data},
#   packs.json. Incremental: deps and objects are cached (ccache, ninja).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${OUT:-$ROOT/web/public/engine}
export WEB_DEPS=$ROOT/engine/build-web-deps   # the web preset expects it here
"$ROOT/scripts/build-web-deps.sh"
export EM_CACHE=$WEB_DEPS/emcache EMSDK_QUIET=1
[ -n "${EMSDK:-}" ] || source "${EMSDK_DIR:-/opt/emsdk}/emsdk_env.sh"

cd "$ROOT/engine"
[ -f build-web/build.ninja ] || cmake --preset web
cmake --build --preset web -j"${JOBS:-4}"

mkdir -p "$OUT"
cp build-web/src/warmux.js build-web/src/warmux.wasm "$OUT/"
# Repack only when data (or the packer) changed since the last run.
if [ ! -f "$OUT/packs.json" ] || [ -n "$(find data "$ROOT/scripts/pack-data.mjs" -newer "$OUT/packs.json" -print -quit)" ]; then
  node "$ROOT/scripts/pack-data.mjs" "$OUT"
fi
ls -l "$OUT/warmux.js" "$OUT/warmux.wasm"
