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

scripts/build-web.sh        # wasm deps (cached) + engine + data packs -> web/public/engine/
node scripts/web-smoke.mjs  # headless browser smoke test: boots, plays, measures fps

npx @warmux/relay           # or: node server/cli.js — relay on :8080
```

Desktop build (optional; the web app is installable as a PWA):

```sh
cd engine && cmake --preset native-release && cmake --build --preset native-release
```

## Hosting a relay

The relay is a single Node process on one port; it works anywhere WebSockets do:

* **Permanent server (Ubuntu/Debian, one command):**
  `curl -fsSL https://raw.githubusercontent.com/Propolisa/warmux/main/scripts/install-relay.sh | sudo bash`
  installs Node and the relay as a sandboxed systemd service that restarts itself
  (crash, boot, failed health check), updates daily, and gets a public `wss://`
  address through Cloudflare Tunnel (`-s -- --token <t> --host <h>` for a fixed one,
  `--lan` for none). It prints a QR code that opens the game with the server saved,
  and publishes the address, signed with the server's own key, to ntfy.sh (and, with
  `--publish <github-token>`, a GitHub repo): pages that trust the key
  (`warmux-relay-key`; `TRUSTED_KEYS` in `web/src/published-relay.ts`) find the server
  by themselves, also after its address changes. Players without WebRTC play through it too.
  `--name`, `--maintainer`, `--contact` and `--location` (detected by default: region and
  country) describe it in the game's server list, where players pick between the public
  servers and those they reached before through a link.
* **LAN:** `node server/cli.js --static web/dist`, then open `http://<lan-ip>:8080`.
* **Tunnel:** run the relay, then `npx localtunnel --port 8080` (or cloudflared);
  share `https://<name>.loca.lt` as the server address.
* **VPS / free Node hosts:** deploy `server/` and set `PORT`.

## Contributors

Original authors: Lami, Haypo, Gentildemon, Lodesi, Kurosu, ZeOlive, FUZxxl,
Stryco, Eyerouge, yeKcim and many more (see `engine/AUTHORS`). Code is GPL-2.0+;
see `LICENSE`.
