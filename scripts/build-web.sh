#!/usr/bin/env bash
# Builds the wasm engine and its data packs into web/public/engine/:
#   warmux.js (ES module, `createWarmux`), warmux.wasm, <pack>.{js,js.metadata,data},
#   packs.json. Incremental: deps and objects are cached (ccache, ninja).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${OUT:-$ROOT/web/public/engine}
mkdir -p "$ROOT/engine/build-web"; exec 9>"$ROOT/engine/build-web/.lock"; flock 9 # concurrent runs queue instead of clobbering
export WEB_DEPS=$ROOT/engine/build-web-deps   # the web preset expects it here
"$ROOT/scripts/build-web-deps.sh"
[ -n "${EMSDK:-}" ] || EMSDK_QUIET=1 source "${EMSDK_DIR:-/opt/emsdk}/emsdk_env.sh"
export EM_CACHE=$WEB_DEPS/emcache # after emsdk_env.sh, which unsets it

cd "$ROOT/engine"
[ -f build-web/build.ninja ] || cmake --preset web
cmake --build --preset web -j"${JOBS:-4}"

mkdir -p "$OUT"
cp build-web/src/warmux.js build-web/src/warmux.wasm "$OUT/"
# Repack only when data (or the packer) changed since the last run.
if [ ! -f "$OUT/packs.json" ] || [ -n "$(find data po "$ROOT/scripts/pack-data.mjs" -newer "$OUT/packs.json" -print -quit)" ]; then
  node "$ROOT/scripts/pack-data.mjs" "$OUT"
fi
# The engine's size, so the client's progress bar knows every byte to come.
# packs.json also gets the content hash of every engine file (cache busting).
node -e 'const [f, w] = process.argv.slice(1), fs = require("fs"), path = require("path"), m = JSON.parse(fs.readFileSync(f));
  const hash = require("crypto").createHash("sha256"), dir = path.dirname(f);
  for (const n of fs.readdirSync(dir).filter((n) => n !== "packs.json").sort()) hash.update(n).update(fs.readFileSync(path.join(dir, n)));
  m.wasm = { size: fs.statSync(w).size }; m.version = hash.digest("hex").slice(0, 12);
  fs.writeFileSync(f, JSON.stringify(m, null, 1) + "\n")' "$OUT/packs.json" "$OUT/warmux.wasm"
ls -l "$OUT/warmux.js" "$OUT/warmux.wasm"
