# Warmux

![logo](logo.png)

Warmux (formerly Wormux) is a free, open-source, turn-based artillery game:
teams of cartoon mascots blow each other up on destructible maps. The original
project died around 2011; this repository keeps it alive and brings it to the
browser, desktop and phone alike.

**Play:** open the GitHub Pages site for this repository. Local games need
nothing else. For online games, point the client at any relay server with
`?server=wss://your-relay.example`.

## Repository layout

| path       | what                                                                  |
|------------|-----------------------------------------------------------------------|
| `engine/`  | C++ game engine (SDL2) and game data; builds native or WebAssembly   |
| `web/`     | Vite + Vue 3 client: menus, settings, touch controls, game canvas    |
| `server/`  | Tiny Node relay for online games (rooms over WebSocket)              |
| `scripts/` | Build and packaging entry points shared by humans and CI             |
| `docs/`    | Architecture and contributor notes                                    |
| `old/`, `community_*`, `data-src/` | Historical archives and art sources (not built) |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit.

## Quick start

```sh
npm install
npm run dev                 # web client with a mock engine (no C++ toolchain needed)

scripts/build-web-deps.sh   # once: wasm dependencies (needs emsdk on PATH)
scripts/build-web.sh        # engine -> web/public/engine/
scripts/pack-data.sh        # data packs -> web/public/engine/

npx @warmux/relay           # or: node server/cli.js — relay on :8080
```

Desktop build (optional; the web app is installable as a PWA):

```sh
cd engine && cmake --preset native-release && cmake --build --preset native-release
```

## Hosting a relay

The relay is a single Node process on one port; it works anywhere WebSockets do:

* **LAN:** `node server/cli.js --static web/dist`, then open `http://<lan-ip>:8080`.
* **Tunnel:** run the relay, then `npx localtunnel --port 8080` (or cloudflared);
  share `https://<name>.loca.lt` as the server address.
* **VPS / free Node hosts:** deploy `server/` and set `PORT`.

## Contributors

Original authors: Lami, Haypo, Gentildemon, Lodesi, Kurosu, ZeOlive, FUZxxl,
Stryco, Eyerouge, yeKcim and many more (see `engine/AUTHORS`). Code is GPL-2.0+;
see `LICENSE`.
