#!/usr/bin/env bash
# Builds everything the wasm engine needs that is not compiled on demand:
#   * Emscripten ports (SDL2 + image/mixer/ttf/gfx/net, libpng, ...) into the
#     Emscripten cache. GitHub "archive" tarballs are not reachable from every
#     network (403); there (or with SEED_PORTS=1) those ports are seeded from a
#     shallow git fetch of the very same ref, and emcc then finds them unpacked
#     and skips the download.
#   * libxml2 (no Emscripten port): a minimal static build, tree/parser/
#     xinclude (+ the xpath/xpointer it requires)/output only, installed into $WEB_DEPS/prefix.
#   * fribidi (no Emscripten port), for right-to-left languages: a static meson
#     cross build into the same prefix.
# Gettext is not built: musl (Emscripten's libc) already implements it.
# libcurl is off.
#
# Idempotent and cached: everything lives under $WEB_DEPS (default
# engine/build-web-deps), which CI caches as a single directory.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WEB_DEPS=${WEB_DEPS:-$ROOT/engine/build-web-deps}
LIBXML2_TAG=v2.13.9
FRIBIDI_TAG=v1.0.16
PORTS="sdl2 sdl2_image sdl2_mixer sdl2_ttf sdl2_gfx sdl2_net libpng zlib ogg vorbis freetype harfbuzz"
# Port variants as linked by engine/CMakeLists.txt (keep in sync).
EMBUILD="sdl2 sdl2_image:formats=png,jpg sdl2_mixer:formats=ogg sdl2_ttf sdl2_gfx sdl2_net libpng zlib"

[ -n "${EMSDK:-}" ] || source "${EMSDK_DIR:-/opt/emsdk}/emsdk_env.sh" >/dev/null 2>&1
export EM_CACHE=${EM_CACHE:-$WEB_DEPS/emcache}
mkdir -p "$WEB_DEPS" "$EM_CACHE"

# --- 1. seed GitHub-archive ports from git when archives are unreachable -------
: "${SEED_PORTS:=$(curl -sfIL -o /dev/null https://github.com/libsdl-org/SDL/archive/refs/tags/release-2.32.10.zip && echo 0 || echo 1)}"
[ "$SEED_PORTS" = 1 ] && python3 - "$EMSDK/upstream/emscripten" $PORTS <<'EOF'
import os, re, shutil, subprocess, sys
sys.path.insert(0, sys.argv[1])
from tools import ports
for name in sys.argv[2:]:
  port = ports.ports_by_name[name]
  fetch = re.search(r"fetch_project\('(\w+)', f'([^']+)'", open(port.__file__).read())
  url = eval("f'" + fetch[2] + "'", vars(port))
  m = re.match(r'https://github\.com/([^/]+)/([^/]+)/archive/(?:refs/tags/)?(.+?)\.(?:zip|tar\.gz)$', url)
  dest = ports.Ports.get_dir(fetch[1])
  marker = os.path.join(dest, '.emscripten_url')
  if not m or (os.path.exists(marker) and open(marker).read().strip() == url):
    continue
  owner, repo, ref = m.groups()
  src = os.path.join(dest, f"{repo}-{re.sub(r'^v(?=[0-9])', '', ref)}")  # GitHub's archive dir name
  print(f'seeding port {name} from git {owner}/{repo}@{ref}', flush=True)
  shutil.rmtree(dest, ignore_errors=True)
  git = lambda *a: subprocess.run(['git', '-C', src, *a], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
  os.makedirs(src)
  git('init', '-q')
  git('fetch', '-q', '--depth', '1', f'https://github.com/{owner}/{repo}.git', ref)
  git('checkout', '-q', 'FETCH_HEAD')
  shutil.rmtree(os.path.join(src, '.git'))
  open(marker, 'w').write(url + '\n')
EOF

# --- 2. build ports + system libs into the cache (no-op when cached) ----------
embuilder build $EMBUILD

# --- 3. libxml2 ---------------------------------------------------------------
PREFIX=$WEB_DEPS/prefix
STAMP=$PREFIX/.libxml2-$LIBXML2_TAG
if [ ! -f "$STAMP" ]; then
  SRC=$WEB_DEPS/src/libxml2-$LIBXML2_TAG
  [ -d "$SRC" ] || git -c advice.detachedHead=false clone -q --depth 1 --branch $LIBXML2_TAG https://github.com/GNOME/libxml2.git "$SRC"
  off() { for o in "$@"; do echo "-DLIBXML2_WITH_$o=OFF"; done; }
  emcmake cmake --fresh -S "$SRC" -B "$WEB_DEPS/build/libxml2" -G Ninja \
    -DCMAKE_BUILD_TYPE=MinSizeRel -DCMAKE_INSTALL_PREFIX="$PREFIX" -DBUILD_SHARED_LIBS=OFF \
    $(off C14N CATALOG DEBUG FTP HTML HTTP ICONV ICU ISO8859X LEGACY LZMA MODULES \
          PATTERN PROGRAMS PYTHON READER REGEXPS SCHEMAS SCHEMATRON TESTS THREADS \
          THREAD_ALLOC VALID WRITER ZLIB) >/dev/null
  cmake --build "$WEB_DEPS/build/libxml2" --target install | tail -1
  touch "$STAMP"
fi
# --- 4. fribidi ----------------------------------------------------------------
STAMP=$PREFIX/.fribidi-$FRIBIDI_TAG
if [ ! -f "$STAMP" ]; then
  SRC=$WEB_DEPS/src/fribidi-$FRIBIDI_TAG
  [ -d "$SRC" ] || git -c advice.detachedHead=false clone -q --depth 1 --branch $FRIBIDI_TAG https://github.com/fribidi/fribidi.git "$SRC"
  command -v meson >/dev/null || python3 -m pip install -q meson
  printf '%s\n' "[binaries]" "c = 'emcc'" "ar = 'emar'" "[host_machine]" "system = 'emscripten'" \
    "cpu_family = 'wasm32'" "cpu = 'wasm32'" "endian = 'little'" > "$WEB_DEPS/emscripten.meson"
  meson setup --wipe "$WEB_DEPS/build/fribidi" "$SRC" --cross-file "$WEB_DEPS/emscripten.meson" \
    --prefix "$PREFIX" --libdir lib --buildtype minsize -Ddefault_library=static \
    -Ddocs=false -Dbin=false -Dtests=false >/dev/null
  ninja -C "$WEB_DEPS/build/fribidi" install | tail -1
  touch "$STAMP"
fi

echo "web deps ready: EM_CACHE=$EM_CACHE prefix=$PREFIX"
