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
connects outward to a relay (`server/`, `@warmux/relay`) that only holds
rooms and passes WebRTC signaling. Game data then flows peer-to-peer over
reliable, ordered DataChannels (TCP-like), in a star: the engine's host
forwards everything, as it always did over TCP. When WebRTC cannot connect
(10 s) and the relay allows it, data falls back to being relayed over the
same WebSockets. The engine protocol is unchanged. The relay also lists rooms
(replacing the old index server and libcurl).

Two deployments of one protocol (`server/protocol.js`):

* **Node** (`server/relay.js`, only `ws`): LAN, tunnels, any small host; relays
  data as the fallback, can serve the built client (`--static`).
* **Cloudflare Workers + Durable Objects** (`server/worker.js`), free plan:
  signaling only (no data relay), one Room object per room, one Lobby object
  for the list, WebSocket Hibernation (no timers), per-IP rate limits, and
  short-lived Cloudflare TURN credentials when configured.

**Address format.** A room address is `wss://relay.host[/prefix]/<room>`
(`ws://` on a LAN; `http(s)://` is accepted too). A bare `<room>` means the
relay at `Module.relayUrl`, else the page's own origin. Room names match
`[A-Za-z0-9_ .-]{1,32}`.

**Endpoints** (one port, path based):

| endpoint                                  | purpose                                                 |
|-------------------------------------------|---------------------------------------------------------|
| WS `/host/<room>?version=<v>&locked=0\|1`  | create a room (409 taken, 429 over the per-IP limit)    |
| WS `/join/<room>`                         | join (404 if missing)                                   |
| WS `/rooms`                               | the room list, pushed on every change (use this in UIs) |
| GET `/rooms`                              | `[{name, version, locked, players}]`, CORS-open         |
| GET `/healthz`                            | `ok`                                                    |

Every peer first receives the text `{"type":"welcome", iceServers,
relayData}`. A joining peer sends and receives signaling as text (`{sdp}`,
`{candidate}`, or `{"type":"relay"}` to choose the fallback) and fallback
data as binary. On the host's socket every binary frame is `u8 type, u32 peer
id (big endian), payload`: 1 = peer joined, 2 = data, 3 = peer left/drop it,
4 = signaling text. Per IP and minute: 10 rooms, 60 joins or list
subscriptions.

**Engine seam.** `engine/lib/warmux/net/web_sdlnet.cpp` implements the subset
of SDL_net's TCP API that `WSocket` uses over the JS library `web_socket.js`
(one stream interface, two transports: DataChannel, relayed WebSocket), so
`WSocket` callers and the protocol are untouched: listening hosts the room
named by `Module.netHost = {address, locked}`, `WSocket::ConnectTo(address,
port)` joins (port ignored). Blocking waits use `emscripten_sleep`
(Asyncify); with no network thread on the web, the main loop and the loops
waiting for peers call `NetworkThread::Poll()`. Everything the engine writes
during one frame leaves as one message (`Module.netBatchMs` batches longer).

**Measured traffic** (`npm run e2e -w server`: two headless Chromium engines
play over the relay through the engine menus; numbers per second of play).
The turn master sends one action per physics frame (50 fps), so traffic is
the same whether or not anyone moves; the lobby is silent, loading a game
sends about 27 KB per peer.

| per link, from the turn master          | messages/s | bytes/s on the wire¹ | +ACKs back |
|-----------------------------------------|-----------:|---------------------:|-----------:|
| before coalescing (relayed WS, 50 fps)  | 100–109    | 1,250 (payload only) | –          |
| one message per frame (default, 33 fps)  | 33         | 2,200                | 824        |
| `netBatchMs = 60`                        | 13         | 1,365                | 314        |

¹ DTLS + SCTP + payload from `RTCPeerConnection.getStats`; add 28 B IP/UDP and
4 B TURN per packet when relayed by TURN (~99 B per frame message).

**Free-plan budget** for the owner's target of 100 full matches a day: 8
players (the engine's `max_teams`), 45 min each, star topology, worst case
(a client is turn master, every message forwarded by the host to 6 others).

| resource (free limit)                         | per full match                                                                 | 100 matches          | margin |
|-----------------------------------------------|--------------------------------------------------------------------------------|----------------------|-------:|
| Worker requests (100k/day)                    | 8 list subscriptions + 1 host + 7 joins, ×2 for reconnects ≈ 32                | 3,200/day            | 31×    |
| DO requests (100k/day)                        | 16 forwarded + 16 lobby updates + ~105 signaling msgs ÷ 20 ≈ 38                | 3,800/day            | 26×    |
| DO duration (13,000 GB-s/day)                 | ≤ 40 wake-ups × 10 s before hibernating × 128 MB ≈ 50 GB-s                     | 5,000 GB-s/day       | 2.6×   |
| TURN, every peer relayed (1,000 GB/month)     | 7 receivers × (50 × 99 B + ACKs 2 KB/s) ≈ 49 KB/s → 131 MB                     | 394 GB/month         | 2.5×   |
| same with `netBatchMs = 60`                   | ≈ 21 KB/s → 57 MB                                                              | 170 GB/month         | 5.9×   |

Without coalescing (two messages per frame) TURN would need about twice as
much and miss the 2× margin. Lobby screens must subscribe to `WS /rooms`
rather than poll `GET /rooms` (each poll costs a Worker and a DO request).
Over a free daily limit, Cloudflare answers errors until 00:00 UTC: new rooms
and joins fail, but matches already running continue (their data is
peer-to-peer); over the TURN allowance, Cloudflare bills $0.05/GB.

**Running a relay.**

```sh
node server/cli.js --static web/dist   # LAN: open http://<lan-ip>:8080, rooms at ws://<lan-ip>:8080/<room>
npx localtunnel --port 8080            # internet: rooms at wss://<name>.loca.lt/<room>
PORT=3000 node server/cli.js           # any VPS / free Node host ($PORT); --stats logs traffic
```

Cloudflare (free account): from `server/`, `npx wrangler login`, then
`npx wrangler deploy`; the relay is `wss://warmux-relay.<subdomain>.workers.dev`
(set it as the UI's relay URL). For TURN (peers behind strict NATs), create a
TURN key in the dashboard (Realtime → TURN) and add it as secrets:
`npx wrangler secret put TURN_KEY_ID` and `npx wrangler secret put
TURN_KEY_API_TOKEN`; without them peers get STUN only. CI can deploy with
`npx wrangler deploy` and a `CLOUDFLARE_API_TOKEN` secret ("Edit Workers"
template). Local check: `npx wrangler dev`, then
`RELAY_URL=http://127.0.0.1:8787 node --test test/relay.test.js`.

Native builds still use plain TCP (host:port); bridging native clients into
relay rooms is a possible follow-up.

## Budgets

* Every gate (build + test) finishes in under 5 minutes; incremental native
  build and web build each under 1 minute.
* 60 fps on a low-end phone at the default internal resolution.
* First playable load: `core` pack + one map, not the 229 MB data tree.
