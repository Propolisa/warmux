#!/usr/bin/env bash
# Headless smoke test of the native build (run from engine/ after
# `cmake --preset native-release && cmake --build --preset native-release`).
# 1. reaches the main menu and saves a frame of it;
# 2. starts an AI-vs-AI game (--play) and saves a frame after a few seconds.
set -euo pipefail

BIN=${BIN:-build-native-release/src/warmux}
OUT=${OUT:-build-native-release/smoke}
mkdir -p "$OUT"

export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
export WARMUX_DATADIR=$PWD/data/ WARMUX_FONT_PATH=$PWD/data/font/Ubuntu-R.ttf
# Fresh profile with two AI teams in different groups, so --play starts a game
export HOME=$(mktemp -d)
trap 'rm -rf "$HOME"' EXIT
mkdir -p "$HOME/.config/wormux"
cat > "$HOME/.config/wormux/config.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<config>
  <version>svn</version>
  <map>abyss</map>
  <game_mode>classic</game_mode>
  <teams>
    <team_0><id>tux</id><player_name>AI 1</player_name><nb_characters>4</nb_characters><ai>default</ai><group>0</group></team_0>
    <team_1><id>gnu</id><player_name>AI 2</player_name><nb_characters>4</nb_characters><ai>default</ai><group>1</group></team_1>
  </teams>
</config>
XML

run() { # name, extra args...
  local name=$1; shift
  timeout 20 "$BIN" --size 1280x720 --screenshot "$OUT/$name.png" "$@" > "$OUT/$name.log" 2>&1 \
    || { echo "FAIL: $name (exit $?)"; tail -20 "$OUT/$name.log"; exit 1; }
  [ -s "$OUT/$name.png" ] || { echo "FAIL: $name produced no screenshot"; exit 1; }
  echo "ok: $name -> $OUT/$name.png"
}

run menu --screenshot-delay 3
run game --screenshot-delay 8 --play
