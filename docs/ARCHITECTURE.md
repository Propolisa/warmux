# Warmux Web — Architecture

One C++ engine, two targets (native desktop, WebAssembly), a Vue shell for
menus, and a tiny relay for online play.

```
engine/   C++ game engine + data (SDL2). Builds native or wasm from one CMake tree.
web/      Vite + Vue 3 client: menus, settings, touch controls, hosts the canvas.
server/   Node relay: game rooms over WebSocket (LAN, localtunnel, any VPS).
scripts/  Build / packaging entry points used by both humans and CI.
docs/     This file and contributor notes.
old/      Historical release archives (read-only, not built).
```

## Rendering seam

The engine already renders everything (destructible terrain, sprites,
particles, HUD) into SDL surfaces in software. Rewriting that onto a GPU
scene graph (Babylon, Pixi) would mean rewriting most of `src/graphic`,
`src/map` and every `Draw()`; it would also make pixel-exact terrain harder.

So the seam is **one streaming texture**: the engine composes a frame in a
software `SDL_Surface` (dirty rectangles only, as upstream already does), the
frame is uploaded with `SDL_UpdateTexture` and presented by `SDL_Renderer`
(WebGL on the web). GPU work is a single textured quad, which scales the
internal resolution to the device. A later 2.5D layer (Babylon or raw WebGL)
can consume the same texture without touching game code.

## Engine on the web

* SDL 1.2 → SDL2 port; the same code builds natively (`cmake`) and for the web
  (`emcmake cmake`) using Emscripten ports (SDL2, image, mixer, ttf, gfx, png).
* Single-threaded on the web (no SharedArrayBuffer, so plain GitHub Pages
  works). Nested menu/game loops yield to the browser via Asyncify at the
  frame-present point.
* Data is split into lazily fetched packs: `core` (gfx, sound, xml, Latin
  font), one pack per map, `music`, and `cjk-font`.

## JS ↔ engine bridge (`web/src/engine/bridge.ts` ↔ `engine/src/web/bridge.cpp`)

All payloads are JSON strings. Exported C functions (`EMSCRIPTEN_KEEPALIVE`):

| export                      | purpose                                                      |
|-----------------------------|--------------------------------------------------------------|
| `wx_catalog() -> json`      | teams, maps, game modes, current config                     |
| `wx_set_config(json)`       | persist options (volume, language, quality, controls…)     |
| `wx_start_game(json)`       | start a game: map, teams, game mode, `network` block         |
| `wx_command(json)`          | in-game commands from the UI (pause, resume, quit, weapon) |

Engine → UI events go through one hook, `Module.onEngineEvent(type, json)`:
`ready`, `game-started`, `game-over` (results), `quit`, `error`, `net`.

Touch controls are UI buttons that dispatch ordinary `KeyboardEvent`s to the
canvas, so the engine needs no touch-specific code for actions.

## Online play

Browsers cannot listen on sockets, so every peer, including the host,
connects outward to `server/` (`@warmux/relay`, Node ≥ 20, only `ws`) over
WebSocket. The relay holds rooms; the host's engine sees each joining client
as an accepted socket (a virtual connection multiplexed over the host's
WebSocket). The engine protocol is unchanged. The relay also lists rooms
(replacing the old index server and libcurl) and can serve the built client
for fully offline LAN play.

**Address format.** A room address is `wss://relay.host[/prefix]/<room>`
(`ws://` on a LAN; `http(s)://` is accepted too). A bare `<room>` means the
relay at `Module.relayUrl`, else the page's own origin. Room names match
`[A-Za-z0-9_ .-]{1,32}`.

**Relay endpoints** (one port, path based, so it works behind localtunnel or
cloudflared):

| endpoint                                   | purpose                                          |
|--------------------------------------------|--------------------------------------------------|
| WS `/host/<room>?version=<v>&locked=0\|1`   | create a room (409 if taken)                     |
| WS `/join/<room>`                          | join (404 if missing); a plain byte stream       |
| GET `/rooms`                               | `[{name, version, locked, players}]`, CORS-open  |
| GET `/healthz`                             | `ok`                                             |
| GET `/*`                                   | static files with `--static <dir>`               |

On the host's WebSocket every binary frame is `u8 type, u32 id (big endian),
payload` with type 1 = client opened, 2 = data, 3 = closed (either way).
Dead peers are dropped by a 30 s ping; a room ends when its host leaves.

**Engine seam.** `engine/lib/warmux/net/web_sdlnet.cpp` implements the subset
of SDL_net's TCP API that `WSocket` uses over the JS library
`web_socket.js`, so `WSocket`/`WSocketSet` callers and the protocol are
untouched: listening hosts the room named by `Module.netHost = {address,
locked}`, `WSocket::ConnectTo(address, port)` joins (port is ignored).
Blocking waits use `emscripten_sleep` (Asyncify). There is no network thread
on the web: the main loop calls `NetworkThread::Poll()` once per frame.

```sh
node server/cli.js --static web/dist   # LAN: open http://<lan-ip>:8080, rooms at ws://<lan-ip>:8080/<room>
npx localtunnel --port 8080            # internet: rooms at wss://<name>.loca.lt/<room>
PORT=3000 node server/cli.js           # any VPS / free Node host ($PORT)
```

Native builds still use plain TCP (host:port); bridging native clients into
relay rooms is a possible follow-up.

## Budgets

* Every gate (build + test) finishes in under 5 minutes; incremental native
  build and web build each under 1 minute.
* 60 fps on a low-end phone at the default internal resolution.
* First playable load: `core` pack + one map, not the 229 MB data tree.
