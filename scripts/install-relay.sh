#!/usr/bin/env bash
# One-shot installer for a permanent Warmux relay on Ubuntu/Debian (20.04+).
#
#   curl -fsSL https://raw.githubusercontent.com/Propolisa/warmux/main/scripts/install-relay.sh | sudo bash
#   curl -fsSL .../install-relay.sh | sudo bash -s -- --token <cloudflare-tunnel-token>
#   curl -fsSL .../install-relay.sh | sudo bash -s -- --lan
#
# What it sets up (safe to run again: it updates in place):
#   * Node 22 in /opt/warmux-node (official build; works on x64, arm64, armv7, x86)
#   * the relay in /opt/warmux-relay, run by systemd as a throwaway sandboxed user
#     (read-only system, no home, no privileges, capped memory/CPU); it carries
#     game data itself for players without WebRTC
#   * restarts: on crash (Restart=always), at boot, and when a health check every
#     minute finds it unresponsive
#   * a daily update of the relay from GitHub (restarted only if it changed)
#   * a public wss:// address through Cloudflare Tunnel (no port forwarding):
#       --token <t>  your own tunnel (Cloudflare dashboard > Zero Trust > Networks >
#                    Tunnels > Create, route a hostname to http://localhost:47474):
#                    a fixed address
#       (default)    a free quick tunnel: works at once, but its address changes
#                    when it restarts; `warmux-relay-url` prints the current one
#   When done it prints the server address and a QR code: scanning it opens Warmux
#   with this server saved as the player's relay (`warmux-relay-url` shows it again).
#       --lan        no tunnel: ws://<this-machine>:47474 on your network only
#   Publishing: every Warmux page finds this server by itself, also after its address
#   changes. The address goes to relay indexes, each a fallback for the others:
#     * the ntfy.sh topic propolisa-warmux-relay: on by default, no account needed
#       (--ntfy <topic> for another, --no-ntfy for none)
#     * --publish <github-token> [--publish-repo <owner/repo>]: also relay.txt in a
#       small public GitHub repo (default Propolisa/warmux-relay-address). The token:
#       a fine-grained one for that repo only, with Contents read and write.
#     --no-publish: none. Choices are kept for later reruns.
#   Every published address is signed with this server's own key (made here once,
#   kept in /etc/warmux-relay/signing.env, never sent anywhere): pages accept only
#   addresses signed by a key they trust, so nobody else can point players at their
#   server by writing to these indexes. `warmux-relay-key` prints the public key,
#   which goes into the game (web/src/published-relay.ts, TRUSTED_KEYS).
#   --host <h>  with --token: the hostname you routed to the tunnel (for the QR code)
#   What the game's server list shows about this server (asked on the first install
#   when run in a terminal; kept for reruns; "" clears one):
#     --name <text>        its name (default "Warmux server")
#     --maintainer <text>  who runs it
#     --contact <text>     a web address or an email
#     --location <text>    where it is; "auto" (default) detects region and country
#                          from the public IP once (ipinfo.io), "none" shows nothing
#   --port <n>  local port (default: the one used before, else 47474, else the next free one)
#   --uninstall remove everything this script installed
set -euo pipefail

REPO_RAW=https://raw.githubusercontent.com/Propolisa/warmux/main
NODE_DIR=/opt/warmux-node
APP_DIR=/opt/warmux-relay
ETC_DIR=/etc/warmux-relay
PORT=""
MODE=quick
TOKEN=""
HOST=""
PUBLISH_TOKEN=""
PUBLISH_REPO=""
NO_PUBLISH=0
NTFY_TOPIC=""
NO_NTFY=0
unset SET_NAME SET_MAINTAINER SET_CONTACT SET_LOCATION
DEFAULT_NTFY=propolisa-warmux-relay   # also in web/src/published-relay.ts
DEFAULT_REPO=Propolisa/warmux-relay-address
UNITS=(warmux-relay.service warmux-tunnel.service warmux-relay-health.service warmux-relay-health.timer
       warmux-relay-update.service warmux-relay-update.timer warmux-relay-publish.service warmux-relay-publish.timer)

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --token) TOKEN="${2:-}"; MODE=token; shift 2 ;;
    --host) HOST="${2:-}"; shift 2 ;;
    --publish) PUBLISH_TOKEN="${2:-}"; shift 2 ;;
    --publish-repo) PUBLISH_REPO="${2:-}"; shift 2 ;;
    --no-publish) NO_PUBLISH=1; shift ;;
    --ntfy) NTFY_TOPIC="${2:-}"; shift 2 ;;
    --no-ntfy) NO_NTFY=1; shift ;;
    --name) SET_NAME="${2-}"; shift 2 ;;
    --maintainer) SET_MAINTAINER="${2-}"; shift 2 ;;
    --contact) SET_CONTACT="${2-}"; shift 2 ;;
    --location) SET_LOCATION="${2-}"; shift 2 ;;
    --lan) MODE=lan; shift ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --uninstall) MODE=uninstall; shift ;;
    -h|--help) echo "options: --token <cloudflare-tunnel-token> [--host <h>] | --lan, --publish <github-token> [--publish-repo <o/r>], --ntfy <topic> | --no-ntfy, --no-publish, --name/--maintainer/--contact/--location <text>, --port <n>, --uninstall (details at the top of the script)"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
command -v systemctl >/dev/null || die "systemd is required"
[ -z "$PORT" ] || [[ "$PORT" =~ ^[0-9]+$ ]] || die "bad port: $PORT"
[ "$MODE" != token ] || [ -n "$TOKEN" ] || die "--token needs a value"

if [ "$MODE" = uninstall ]; then
  say "Removing the Warmux relay"
  systemctl disable --now "${UNITS[@]}" 2>/dev/null || true
  for u in "${UNITS[@]}"; do rm -f "/etc/systemd/system/$u"; done
  rm -rf "$APP_DIR" "$NODE_DIR" "$ETC_DIR" /var/lib/private/warmux-relay /var/lib/warmux-relay /usr/local/bin/warmux-relay-publish /usr/local/lib/warmux-relay-publish.mjs /usr/local/bin/warmux-relay-url /usr/local/bin/warmux-relay-key /usr/local/bin/warmux-relay-update /usr/local/bin/cloudflared-warmux
  systemctl daemon-reload
  say "Done"
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive

# --- Port: keep the one used before; else 47474, or the next free one if it's taken ----------
systemctl stop warmux-tunnel.service warmux-relay.service 2>/dev/null || true
port_busy() {
  { command -v ss >/dev/null && ss -Htln "sport = :$1" | grep -q .; } ||
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}
if [ -n "$PORT" ]; then
  ! port_busy "$PORT" || die "port $PORT is used by another program (ss -tlnp | grep :$PORT)"
else
  PORT=$(cat "$ETC_DIR/port" 2>/dev/null || echo 47474)
  if port_busy "$PORT"; then
    old=$PORT
    for p in $(seq 47475 47599); do port_busy "$p" || { PORT=$p; break; }; done
    [ "$PORT" != "$old" ] || die "no free port between 47474 and 47599"
    say "Port $old is taken by another program: using $PORT"
  fi
fi
mkdir -p "$ETC_DIR"; echo "$PORT" > "$ETC_DIR/port"
need=()
for c in curl tar xz qrencode; do command -v "$c" >/dev/null || need+=("$c"); done
if [ ${#need[@]} -gt 0 ]; then
  say "Installing ${need[*]}"
  apt-get update -qq || true
  apt-get install -y -qq curl ca-certificates tar xz-utils >/dev/null
  apt-get install -y -qq qrencode >/dev/null 2>&1 || say "qrencode unavailable: no QR code, the link is printed instead"
fi

# --- Node ---------------------------------------------------------------------------
case "$(uname -m)" in
  x86_64) NARCH=x64; DIST=https://nodejs.org/dist ;;
  aarch64|arm64) NARCH=arm64; DIST=https://nodejs.org/dist ;;
  armv7l|armv8l) NARCH=armv7l; DIST=https://nodejs.org/dist ;;
  i?86) NARCH=x86; DIST=https://unofficial-builds.nodejs.org/download/release ;;
  *) die "unsupported CPU: $(uname -m)" ;;
esac
if ! "$NODE_DIR/bin/node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; then
  say "Installing Node 22 ($NARCH)"
  if [ "$NARCH" = x86 ]; then
    ver=$(curl -fsSL "$DIST/index.json" | grep -o '"version":"v22\.[0-9.]*"' | head -1 | cut -d'"' -f4)
  else
    ver=$(curl -fsSL "$DIST/latest-v22.x/SHASUMS256.txt" | grep -o 'node-v22\.[0-9.]*' | head -1 | cut -d- -f2)
  fi
  [ -n "$ver" ] || die "could not find a Node 22 build for $NARCH"
  tmp=$(mktemp -d)
  curl -fsSL "$DIST/$ver/node-$ver-linux-$NARCH.tar.xz" -o "$tmp/node.tar.xz"
  curl -fsSL "$DIST/$ver/SHASUMS256.txt" | grep " node-$ver-linux-$NARCH.tar.xz\$" | sed "s| .*| $tmp/node.tar.xz|" | sha256sum -c --quiet \
    || die "Node download failed its checksum"
  rm -rf "$NODE_DIR"; mkdir -p "$NODE_DIR"
  tar -xJf "$tmp/node.tar.xz" -C "$NODE_DIR" --strip-components=1
  rm -rf "$tmp"
fi
NODE="$NODE_DIR/bin/node"
say "Node $("$NODE" -v)"

# --- The relay (and its updater) ----------------------------------------------------------
mkdir -p "$ETC_DIR"
cat > /usr/local/bin/warmux-relay-update <<EOF
#!/usr/bin/env bash
# Fetches the relay from GitHub; installs and restarts it only when it changed.
set -euo pipefail
export HOME="\${HOME:-/root}"
tmp=\$(mktemp -d); trap 'rm -rf "\$tmp"' EXIT
for f in cli.js relay.js protocol.js package.json; do
  curl -fsSL --retry 3 "$REPO_RAW/server/\$f" -o "\$tmp/\$f"
done
changed=0
for f in cli.js relay.js protocol.js package.json; do cmp -s "\$tmp/\$f" "$APP_DIR/\$f" || changed=1; done
[ -d "$APP_DIR/node_modules/ws" ] || changed=1
if [ "\$changed" = 1 ]; then
  mkdir -p "$APP_DIR"
  cp "\$tmp"/* "$APP_DIR/"
  (cd "$APP_DIR" && PATH="$NODE_DIR/bin:\$PATH" npm install --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error)
  chown -R root:root "$APP_DIR"; chmod -R a+rX,go-w "$APP_DIR"
  systemctl try-restart warmux-relay.service 2>/dev/null || true
  echo "relay updated"
else
  echo "relay up to date"
fi
EOF
chmod 755 /usr/local/bin/warmux-relay-update
say "Installing the relay"
/usr/local/bin/warmux-relay-update

# The sandbox shared by the relay and the tunnel.
SANDBOX='DynamicUser=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @mount @debug @cpu-emulation @obsolete
SystemCallErrorNumber=EPERM
UMask=0077
Restart=always
RestartSec=3'

# With a tunnel, only this machine may reach the relay.
LOCAL_ONLY=""
[ "$MODE" = lan ] || LOCAL_ONLY=$'IPAddressAllow=localhost\nIPAddressDeny=any'

cat > /etc/systemd/system/warmux-relay.service <<EOF
[Unit]
Description=Warmux relay (rooms, WebRTC signaling, relayed game data)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=$NODE $APP_DIR/cli.js --port $PORT
EnvironmentFile=-$ETC_DIR/info.env
Environment=NODE_ENV=production
$SANDBOX
$LOCAL_ONLY
MemoryMax=512M
TasksMax=64
CPUQuota=150%
LimitNOFILE=8192

[Install]
WantedBy=multi-user.target
EOF

# --- Health check: restart the relay if it stops answering --------------------------------------
cat > /etc/systemd/system/warmux-relay-health.service <<EOF
[Unit]
Description=Restart the Warmux relay if it stops answering

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'curl -fsS -m 10 http://127.0.0.1:$PORT/healthz >/dev/null || { echo "relay not answering: restarting"; systemctl restart warmux-relay.service; }'
EOF
cat > /etc/systemd/system/warmux-relay-health.timer <<'EOF'
[Unit]
Description=Check the Warmux relay every minute

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
EOF

# --- Daily update -----------------------------------------------------------------------------
cat > /etc/systemd/system/warmux-relay-update.service <<'EOF'
[Unit]
Description=Update the Warmux relay from GitHub
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/usr/local/bin/warmux-relay-update
EOF
cat > /etc/systemd/system/warmux-relay-update.timer <<'EOF'
[Unit]
Description=Update the Warmux relay daily

[Timer]
OnCalendar=*-*-* 04:30
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
EOF

# --- Tunnel ---------------------------------------------------------------------------------
if [ "$MODE" != lan ]; then
  case "$(uname -m)" in
    x86_64) CARCH=amd64 ;; aarch64|arm64) CARCH=arm64 ;; armv7l|armv8l) CARCH=arm ;; i?86) CARCH=386 ;;
  esac
  say "Installing cloudflared ($CARCH)"
  curl -fsSL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CARCH" \
    -o /usr/local/bin/cloudflared-warmux.new
  chmod 755 /usr/local/bin/cloudflared-warmux.new
  mv /usr/local/bin/cloudflared-warmux.new /usr/local/bin/cloudflared-warmux
  if [ "$MODE" = token ]; then
    umask 077; printf 'TUNNEL_TOKEN=%s\n' "$TOKEN" > "$ETC_DIR/tunnel.env"; umask 022
    TUNNEL_CMD="/usr/local/bin/cloudflared-warmux tunnel --no-autoupdate run"
    TUNNEL_ENV="EnvironmentFile=$ETC_DIR/tunnel.env"
  else
    rm -f "$ETC_DIR/tunnel.env"
    TUNNEL_CMD="/usr/local/bin/cloudflared-warmux tunnel --no-autoupdate --url http://localhost:$PORT"
    TUNNEL_ENV=""
  fi
  cat > /etc/systemd/system/warmux-tunnel.service <<EOF
[Unit]
Description=Cloudflare Tunnel for the Warmux relay
After=network-online.target warmux-relay.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=$TUNNEL_CMD
$TUNNEL_ENV
$SANDBOX
MemoryMax=256M
TasksMax=64

[Install]
WantedBy=multi-user.target
EOF
  if [ -n "$HOST" ]; then echo "$HOST" > "$ETC_DIR/host"; elif [ "$MODE" = quick ]; then rm -f "$ETC_DIR/host"; fi
  cat > /usr/local/bin/warmux-relay-url <<'EOF'
#!/bin/sh
# Prints the relay's public address, a link that opens Warmux with it saved as the
# relay, and that link's QR code. --address: the address alone.
GAME=https://propolisa.github.io/warmux/
host=$(cat /etc/warmux-relay/host 2>/dev/null)
if [ -n "$host" ]; then addr="wss://${host#*://}"; addr="${addr%/}"
else
  # A quick tunnel's newest address (it changes when the tunnel restarts).
  # Only the running tunnel's log: an earlier run's address is dead.
  inv=$(systemctl show -p InvocationID --value warmux-tunnel.service 2>/dev/null)
  [ -n "$inv" ] && url=$(journalctl "_SYSTEMD_INVOCATION_ID=$inv" --no-pager -o cat 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)
  [ -n "$url" ] && addr="wss://${url#https://}"
fi
if [ -z "$addr" ]; then
  if [ -f /etc/warmux-relay/tunnel.env ]; then echo "unknown hostname: rerun the installer with --token <t> --host <hostname>" >&2
  else echo "no address yet: the tunnel is still starting (or run with sudo to read its log)" >&2; fi
  exit 1
fi
[ "$1" = --address ] && { echo "$addr"; exit 0; }
link="${GAME}?server=$(printf %s "$addr" | sed 's/:/%3A/g; s#/#%2F#g')#online"
echo "Server address: $addr"
echo "Open in Warmux: $link"
if command -v qrencode >/dev/null; then
  echo "Scan to open Warmux with this server saved:"
  qrencode -t ANSIUTF8 -m 2 "$link"
fi
EOF
  chmod 755 /usr/local/bin/warmux-relay-url
else
  systemctl disable --now warmux-tunnel.service 2>/dev/null || true
  rm -f /etc/systemd/system/warmux-tunnel.service /usr/local/bin/cloudflared-warmux /usr/local/bin/warmux-relay-url "$ETC_DIR/tunnel.env"
fi

# --- Publishing the address (ntfy.sh, GitHub) -------------------------------------------------------
# Settings kept in $ETC_DIR/publish.env for reruns: NTFY_TOPIC, and GITHUB_TOKEN + PUBLISH_REPO.
OLD_NTFY=""; OLD_TOKEN=""; OLD_REPO=""
if [ -f "$ETC_DIR/publish.env" ]; then
  OLD_NTFY=$(sed -n 's/^NTFY_TOPIC=//p' "$ETC_DIR/publish.env")
  OLD_TOKEN=$(sed -n 's/^GITHUB_TOKEN=//p' "$ETC_DIR/publish.env")
  OLD_REPO=$(sed -n 's/^PUBLISH_REPO=//p' "$ETC_DIR/publish.env")
fi
if [ "$NO_PUBLISH" = 1 ] || [ "$MODE" = lan ]; then
  rm -f "$ETC_DIR/publish.env"
else
  ntfy=${NTFY_TOPIC:-${OLD_NTFY:-$DEFAULT_NTFY}}; [ "$NO_NTFY" = 1 ] && ntfy=""
  token=${PUBLISH_TOKEN:-$OLD_TOKEN}
  repo=${PUBLISH_REPO:-${OLD_REPO:-$DEFAULT_REPO}}; [ -n "$token" ] || repo=""
  umask 077
  printf 'NTFY_TOPIC=%s\nGITHUB_TOKEN=%s\nPUBLISH_REPO=%s\n' "$ntfy" "$token" "$repo" > "$ETC_DIR/publish.env"
  umask 022
  [ -n "$ntfy$repo" ] || rm -f "$ETC_DIR/publish.env"
fi
PUBLISH=0; [ -f "$ETC_DIR/publish.env" ] && PUBLISH=1

cat > /usr/local/bin/warmux-relay-publish <<PUBLISH_EOF
#!/usr/bin/env bash
# Publishes the relay's current address, signed, to every index set in $ETC_DIR/publish.env
# (ntfy.sh topic NTFY_TOPIC; relay.txt in GitHub repo PUBLISH_REPO with GITHUB_TOKEN):
# when it changed, ntfy.sh also every 6 hours (it forgets after 12), or with --force.
# Each index on its own: one failing doesn't hold back the others.
set -uo pipefail
[ -n "\${NTFY_TOPIC+set}" ] || { set -a; . $ETC_DIR/publish.env; set +a; }
[ -n "\${SIGNING_KEY:-}" ] || { set -a; . $ETC_DIR/signing.env; set +a; }
addr=\$(/usr/local/bin/warmux-relay-url --address 2>/dev/null) || exit 0
# Signed now: pages take the newest validly signed record of all indexes.
record=\$($NODE /usr/local/lib/warmux-relay-publish.mjs record "\$addr") || { echo "could not sign the address" >&2; exit 1; }
dir="\${STATE_DIRECTORY:-/var/lib/warmux-relay}"; mkdir -p "\$dir"
force=0; [ "\${1:-}" = --force ] && force=1
due() { [ "\$force" = 1 ] || [ "\$(cat "\$dir/\$1" 2>/dev/null)" != "\$2" ] || { [ -n "\${3:-}" ] && [ -z "\$(find "\$dir/\$1" -mmin -"\$3" 2>/dev/null)" ]; }; }
failed=0
if [ -n "\${NTFY_TOPIC:-}" ] && due ntfy "\$NTFY_TOPIC \$addr" 360; then
  if curl -fsS -m 20 --retry 2 -d "\$record" "https://ntfy.sh/\$NTFY_TOPIC" >/dev/null; then
    echo "\$NTFY_TOPIC \$addr" > "\$dir/ntfy"; echo "published \$addr to ntfy.sh/\$NTFY_TOPIC"
  else echo "could not publish to ntfy.sh/\$NTFY_TOPIC" >&2; failed=1; fi
fi
if [ -n "\${GITHUB_TOKEN:-}" ] && [ -n "\${PUBLISH_REPO:-}" ] && due github "\$PUBLISH_REPO \$addr"; then
  if $NODE /usr/local/lib/warmux-relay-publish.mjs github "\$PUBLISH_REPO" "\$record"; then
    echo "\$PUBLISH_REPO \$addr" > "\$dir/github"
  else failed=1; fi
fi
exit \$failed
PUBLISH_EOF
chmod 755 /usr/local/bin/warmux-relay-publish
mkdir -p /usr/local/lib
cat > /usr/local/lib/warmux-relay-publish.mjs <<'PUBLISH_EOF'
// The relay's signed address records (web/src/published-relay.ts reads them):
//   "<address> <unix seconds> <signature>", the signature ECDSA P-256 / SHA-256
//   (raw r|s, base64url) of "warmux-relay\n<address>\n<seconds>" by SIGNING_KEY.
// node warmux-relay-publish.mjs keygen            prints SIGNING_KEY=<pkcs8, base64>
// node warmux-relay-publish.mjs pubkey            the public key: raw point, base64url
// node warmux-relay-publish.mjs record <address>  a signed record, now
// node warmux-relay-publish.mjs github <owner/repo> <record>  writes relay.txt (GITHUB_TOKEN)
import crypto from 'node:crypto'
const [cmd, ...args] = process.argv.slice(2)
const b64url = (buf) => Buffer.from(buf).toString('base64url')
const privateKey = () => crypto.createPrivateKey({ key: Buffer.from(process.env.SIGNING_KEY ?? '', 'base64'), format: 'der', type: 'pkcs8' })
if (cmd === 'keygen') {
  const { privateKey: k } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  console.log(`SIGNING_KEY=${k.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`)
} else if (cmd === 'pubkey') {
  const jwk = crypto.createPublicKey(privateKey()).export({ format: 'jwk' })
  console.log(b64url(Buffer.concat([Buffer.of(4), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])))
} else if (cmd === 'record') {
  const [addr] = args, ts = Math.floor(Date.now() / 1000)
  const sig = crypto.sign('sha256', Buffer.from(`warmux-relay\n${addr}\n${ts}`), { key: privateKey(), dsaEncoding: 'ieee-p1363' })
  console.log(`${addr} ${ts} ${b64url(sig)}`)
} else if (cmd === 'github') {
  const [repo, record] = args
  const api = `https://api.github.com/repos/${repo}/contents/relay.txt`
  const headers = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'warmux-relay' }
  try {
    const now = await fetch(api, { headers })
    const sha = now.ok ? (await now.json()).sha : undefined
    const put = await fetch(api, {
      method: 'PUT', headers,
      body: JSON.stringify({ message: `relay: ${record.split(' ')[0]}`, content: Buffer.from(`${record}\n`).toString('base64'), sha }),
    })
    if (!put.ok) throw new Error(`${put.status} ${(await put.text()).slice(0, 200)}`)
    console.log(`published ${record.split(' ')[0]} to github.com/${repo}`)
  } catch (e) {
    console.error(`could not publish to github.com/${repo}: ${e.message}`)
    process.exit(1)
  }
} else {
  console.error('usage: keygen | pubkey | record <address> | github <owner/repo> <record>')
  process.exit(2)
}
PUBLISH_EOF
# The signing key: made once, kept across reruns and --no-publish (only --uninstall drops it).
if ! grep -q '^SIGNING_KEY=.' "$ETC_DIR/signing.env" 2>/dev/null; then
  say "Making this server's signing key"
  umask 077; "$NODE" /usr/local/lib/warmux-relay-publish.mjs keygen > "$ETC_DIR/signing.env"; umask 022
fi
chmod 600 "$ETC_DIR/signing.env"
cat > /usr/local/bin/warmux-relay-key <<PUBLISH_EOF
#!/bin/sh
# Prints the public key that Warmux pages check this relay's published addresses with.
set -a; . $ETC_DIR/signing.env; set +a
exec $NODE /usr/local/lib/warmux-relay-publish.mjs pubkey
PUBLISH_EOF
chmod 700 /usr/local/bin/warmux-relay-key

# --- What the server list shows (GET /info) -----------------------------------------------------
# Kept in $ETC_DIR/info.env (systemd's KEY="value" lines) for the relay and for reruns.
info_get() { sed -n "s/^$1=\"\(.*\)\"\$/\1/p" "$ETC_DIR/info.env" 2>/dev/null | sed 's/\\"/"/g; s/\\\\/\\/g'; }
info_put() { printf '%s="%s"\n' "$1" "$(printf '%s' "$2" | tr -d '\000-\037\177' | sed 's/\\/\\\\/g; s/"/\\"/g')"; }
ask() { # ask <prompt> <default>: from the terminal on a first install, else the default
  local answer=""
  if [ -z "$FIRST_INFO" ] || ! { : </dev/tty; } 2>/dev/null; then printf '%s' "$2"; return; fi
  printf '%s [%s]: ' "$1" "$2" >/dev/tty; IFS= read -r answer </dev/tty || true
  printf '%s' "${answer:-$2}"
}
FIRST_INFO=""; [ -f "$ETC_DIR/info.env" ] || FIRST_INFO=1
[ -n "$FIRST_INFO" ] && { : </dev/tty; } 2>/dev/null && echo "About this server, for the game's server list (Enter keeps the suggestion):" >/dev/tty
name=${SET_NAME-$( [ -n "$FIRST_INFO" ] && ask "  Server name" "Warmux server" || info_get WARMUX_NAME )}
maintainer=${SET_MAINTAINER-$( [ -n "$FIRST_INFO" ] && ask "  Your name or nickname (optional)" "" || info_get WARMUX_MAINTAINER )}
contact=${SET_CONTACT-$( [ -n "$FIRST_INFO" ] && ask "  Web site or email (optional)" "" || info_get WARMUX_CONTACT )}
location=${SET_LOCATION-$( [ -n "$FIRST_INFO" ] && echo auto || info_get WARMUX_LOCATION )}
country=$( [ -n "${SET_LOCATION+set}" ] || [ -n "$FIRST_INFO" ] || info_get WARMUX_COUNTRY )
case "$location" in
  auto)
    geo=$(curl -fsS -m 10 https://ipinfo.io/json 2>/dev/null || true)
    region=$(printf '%s' "$geo" | sed -n 's/^ *"region": *"\([^"]*\)".*/\1/p' | head -1)
    country=$(printf '%s' "$geo" | sed -n 's/^ *"country": *"\([A-Z][A-Z]\)".*/\1/p' | head -1)
    location="${region:+$region, }$country"
    [ -n "$location" ] && say "Location detected: $location (region and country only; --location to change)" \
      || say "Could not detect the location (--location <text> sets it)" ;;
  none) location=""; country="" ;;
esac
[ -z "${SET_NAME+set}" ] && [ -z "$name" ] && [ -n "$FIRST_INFO" ] && name="Warmux server"
umask 077
{
  info_put WARMUX_NAME "$name"; info_put WARMUX_MAINTAINER "$maintainer"; info_put WARMUX_CONTACT "$contact"
  info_put WARMUX_LOCATION "$location"; info_put WARMUX_COUNTRY "$country"
  info_put WARMUX_KEY "$(/usr/local/bin/warmux-relay-key)"
} > "$ETC_DIR/info.env"
umask 022
chmod 644 "$ETC_DIR/info.env" # nothing secret: the relay shows it to anyone
if [ "$PUBLISH" = 1 ]; then
  cat > /etc/systemd/system/warmux-relay-publish.service <<PUBLISH_EOF
[Unit]
Description=Publish the Warmux relay's address when it changes
After=network-online.target warmux-tunnel.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/warmux-relay-publish
EnvironmentFile=$ETC_DIR/publish.env
EnvironmentFile=$ETC_DIR/signing.env
StateDirectory=warmux-relay
SupplementaryGroups=systemd-journal
$(printf '%s\n' "$SANDBOX" | grep -vE '^(Restart|RestartSec)=')
PUBLISH_EOF
  cat > /etc/systemd/system/warmux-relay-publish.timer <<'PUBLISH_EOF'
[Unit]
Description=Check the Warmux relay's address every 30 seconds

[Timer]
OnBootSec=20s
OnUnitActiveSec=30s
AccuracySec=5s

[Install]
WantedBy=timers.target
PUBLISH_EOF
else
  systemctl disable --now warmux-relay-publish.timer 2>/dev/null || true
  rm -f /etc/systemd/system/warmux-relay-publish.service /etc/systemd/system/warmux-relay-publish.timer
fi

# --- Start everything -----------------------------------------------------------------------------
say "Starting services"
systemctl daemon-reload
systemctl enable --now warmux-relay.service warmux-relay-health.timer warmux-relay-update.timer >/dev/null
systemctl restart warmux-relay.service
[ "$MODE" = lan ] || { systemctl enable warmux-tunnel.service >/dev/null; systemctl restart warmux-tunnel.service; }
[ "$PUBLISH" = 0 ] || systemctl enable --now warmux-relay-publish.timer >/dev/null

for _ in $(seq 1 20); do curl -fsS -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 \
  || { systemctl --no-pager status warmux-relay.service 2>&1 | head -15; echo; journalctl -u warmux-relay.service -n 40 --no-pager -o cat; \
       die "the relay did not start (its status and log are above)"; }
say "Relay running on port $PORT"

echo
case "$MODE" in
  lan)
    ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    echo "Server address (this network only): ws://${ip:-<this-machine>}:$PORT"
    echo "Note: the https game page can't use ws:// addresses; for that, rerun without --lan."
    echo "Players: enter the address in the game's settings." ;;
  *)
    for _ in $(seq 1 30); do /usr/local/bin/warmux-relay-url --address >/dev/null 2>&1 && break; sleep 1; done
    /usr/local/bin/warmux-relay-url || echo "Run warmux-relay-url in a moment for the address and QR code."
    echo
    if [ "$PUBLISH" = 1 ]; then
      if /usr/local/bin/warmux-relay-publish --force; then
        echo "Published (signed). Warmux pages find this server by themselves, also after its"
        echo "address changes, once they trust this server's key:"
        echo "  $(/usr/local/bin/warmux-relay-key)"
        echo "(it goes into web/src/published-relay.ts, TRUSTED_KEYS; warmux-relay-key prints it again)."
      else
        echo "Publishing failed (above). It retries every 30 seconds."
        echo "For GitHub: check that the repo exists and is public, and that the token may write it."
      fi
    elif [ "$MODE" = quick ]; then
      echo "This quick-tunnel address changes when the tunnel restarts (reboots included):"
      echo "warmux-relay-url shows the current one. Rerun without --no-publish so every"
      echo "Warmux page finds it by itself."
    fi ;;
esac
echo
echo "Listed as: ${name:-Warmux server}${maintainer:+, by $maintainer}${location:+ ($location)}  (change: rerun with --name, --maintainer, --contact, --location)"
echo "Logs:      journalctl -u warmux-relay -f     (tunnel: -u warmux-tunnel)"
echo "Update:    warmux-relay-update               (also runs daily)"
echo "Remove:    rerun this script with --uninstall"
