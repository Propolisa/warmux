#!/usr/bin/env bash
# Headless AI-vs-AI match on the native build: four AI teams (dumb, default,
# strong, default), the same seed (--unrandom), the clock fast-forwarded.
# Prints the AI's decisions and lines ("ai:", "ai-say:", ...) to $OUT/match.log.
# With RUNS=2 it plays the same match twice, the second at a third of the
# speed (more frames per step, other timings), and checks both made the very
# same decisions and said the very same lines: the AI thinks in game steps,
# not in wall-clock time.
# Run from engine/ after `cmake --preset native-release && cmake --build --preset native-release`.
set -euo pipefail

BIN=${BIN:-build-native-release/src/warmux}
SECONDS_PER_RUN=${SECONDS_PER_RUN:-90}
SPEED=${SPEED:-8}
RUNS=${RUNS:-1}
if [ -z "${OUT:-}" ]; then OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT; fi

export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
export WARMUX_DATADIR=$PWD/data/ WARMUX_FONT_PATH=$PWD/data/font/Ubuntu-R.ttf

run() { # name, speed
  local name=$1 speed=$2
  mkdir -p "$OUT/$name/.config/wormux"
  cat > "$OUT/$name/.config/wormux/config.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<config>
  <version>svn</version>
  <map>${MAP:-abyss}</map>
  <game_mode>classic</game_mode>
  <teams>
    <team_0><id>tux</id><player_name>Ada</player_name><nb_characters>3</nb_characters><ai>dumb</ai><group>0</group></team_0>
    <team_1><id>gnu</id><player_name>Bob</player_name><nb_characters>3</nb_characters><ai>default</ai><group>1</group></team_1>
    <team_2><id>firefox</id><player_name>Cy</player_name><nb_characters>3</nb_characters><ai>strong</ai><group>2</group></team_2>
    <team_3><id>android</id><player_name>Di</player_name><nb_characters>3</nb_characters><ai>default</ai><group>3</group></team_3>
  </teams>
</config>
XML
  env HOME="$OUT/$name" WARMUX_FAST_FORWARD=$speed timeout -s KILL $((SECONDS_PER_RUN + 30)) "$BIN" --unrandom --play -q \
    --size 640x480 --screenshot "$OUT/$name.png" --screenshot-delay "$SECONDS_PER_RUN" > "$OUT/$name.log" 2>&1 || true
  grep -E '^ai(-say|-gag|-vow)?:' "$OUT/$name.log" > "$OUT/$name.ai" || true
}

run match1 "$SPEED" &
[ "$RUNS" -ge 2 ] && run match2 $(( SPEED > 2 ? SPEED / 3 : 1 )) &
wait
cp "$OUT/match1.ai" "$OUT/match.log"
echo "turns: $(grep -c '^ai:' "$OUT/match.log"); lines said: $(grep -c '^ai-say:' "$OUT/match.log"); gags: $(grep -c '^ai-gag:' "$OUT/match.log"); vows: $(grep -c '^ai-vow:' "$OUT/match.log")"
if [ "$RUNS" -ge 2 ]; then
  n=$(( $(wc -l < "$OUT/match1.ai") < $(wc -l < "$OUT/match2.ai") ? $(wc -l < "$OUT/match1.ai") : $(wc -l < "$OUT/match2.ai") ))
  if [ "$n" -gt 10 ] && cmp -s <(head -n "$n" "$OUT/match1.ai") <(head -n "$n" "$OUT/match2.ai"); then
    echo "ok: both matches made the same $n decisions and lines"
  else
    echo "FAIL: the matches differ"; diff <(head -n "$n" "$OUT/match1.ai") <(head -n "$n" "$OUT/match2.ai") | head -10; exit 1
  fi
fi
