#!/usr/bin/env bash
# Checks that the simulation does not depend on the display rate (render
# interpolation, docs/ARCHITECTURE.md): plays the same AI-vs-AI game
# (--unrandom) twice in a debug build, once drawing as fast as possible and
# once at 13 fps (several steps per frame), and compares the per-step state
# digests (-d game.statehash) over the steps both runs reached.
# Run from engine/ after `cmake --preset native-debug && cmake --build --preset native-debug`.
set -euo pipefail

BIN=${BIN:-build-native-debug/src/warmux}
SECONDS_PER_RUN=${SECONDS_PER_RUN:-60}
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
export WARMUX_DATADIR=$PWD/data/ WARMUX_FONT_PATH=$PWD/data/font/Ubuntu-R.ttf

run() { # name, max_fps, extra env...
  local name=$1 fps=$2; shift 2
  mkdir -p "$OUT/$name/.config/wormux"
  cat > "$OUT/$name/.config/wormux/config.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<config>
  <version>svn</version>
  <map>${MAP:-abyss}</map>
  <game_mode>classic</game_mode>
  <video><max_fps>$fps</max_fps></video>
  <teams>
    <team_0><id>tux</id><player_name>AI 1</player_name><nb_characters>4</nb_characters><ai>default</ai><group>0</group></team_0>
    <team_1><id>gnu</id><player_name>AI 2</player_name><nb_characters>4</nb_characters><ai>default</ai><group>1</group></team_1>
  </teams>
</config>
XML
  env HOME="$OUT/$name" "$@" timeout -s KILL $((SECONDS_PER_RUN + 30)) "$BIN" --unrandom --play -d game.statehash \
    --size 640x480 --screenshot "$OUT/$name.png" --screenshot-delay "$SECONDS_PER_RUN" > "$OUT/$name.log" 2>&1 || true
  grep -o 'game.statehash.*' "$OUT/$name.log" | awk '{print $(NF-1), $NF}' > "$OUT/$name.hash"
  grep -E 'Missed assertion' "$OUT/$name.log" | sort | uniq -c | sed "s/^/$name: /" || true
}

run fast 0 &                       # vsync not honoured by the dummy driver: unlimited
run slow 13 SDL_RENDER_VSYNC=0 &   # no vsync: Video::Flip caps at max_fps
wait

n=$(( $(wc -l < "$OUT/fast.hash") < $(wc -l < "$OUT/slow.hash") ? $(wc -l < "$OUT/fast.hash") : $(wc -l < "$OUT/slow.hash") ))
frames() { grep -o '[0-9.]* fps' "$OUT/$1.log" | tail -1; }
echo "fast run: $(wc -l < "$OUT/fast.hash") steps; slow run: $(wc -l < "$OUT/slow.hash") steps; comparing $n"
if [ "$n" -gt 500 ] && cmp -s <(head -n "$n" "$OUT/fast.hash") <(head -n "$n" "$OUT/slow.hash"); then
  echo "ok: identical state digests over $n steps (last: $(sed -n "${n}p" "$OUT/fast.hash"))"
else
  echo "FAIL: state digests differ"; diff <(head -n "$n" "$OUT/fast.hash") <(head -n "$n" "$OUT/slow.hash") | head -5
  exit 1
fi
