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
#   --host <h>  with --token: the hostname you routed to the tunnel (for the QR code)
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
UNITS=(warmux-relay.service warmux-tunnel.service warmux-relay-health.service warmux-relay-health.timer
       warmux-relay-update.service warmux-relay-update.timer)

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --token) TOKEN="${2:-}"; MODE=token; shift 2 ;;
    --host) HOST="${2:-}"; shift 2 ;;
    --lan) MODE=lan; shift ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --uninstall) MODE=uninstall; shift ;;
    -h|--help) echo "options: --token <cloudflare-tunnel-token> | --lan, --port <n>, --uninstall (details at the top of the script)"; exit 0 ;;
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
  rm -rf "$APP_DIR" "$NODE_DIR" "$ETC_DIR" /usr/local/bin/warmux-relay-url /usr/local/bin/warmux-relay-update /usr/local/bin/cloudflared-warmux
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
  url=$(journalctl -u warmux-tunnel.service --no-pager -o cat 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)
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

# --- Start everything -----------------------------------------------------------------------------
say "Starting services"
systemctl daemon-reload
systemctl enable --now warmux-relay.service warmux-relay-health.timer warmux-relay-update.timer >/dev/null
systemctl restart warmux-relay.service
[ "$MODE" = lan ] || { systemctl enable warmux-tunnel.service >/dev/null; systemctl restart warmux-tunnel.service; }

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
    if [ "$MODE" = quick ]; then
      echo
      echo "This quick-tunnel address changes when the tunnel restarts (reboots included):"
      echo "warmux-relay-url shows the current one, or rerun with --token <t> --host <h> for a fixed one."
    fi ;;
esac
echo
echo "Logs:      journalctl -u warmux-relay -f     (tunnel: -u warmux-tunnel)"
echo "Update:    warmux-relay-update               (also runs daily)"
echo "Remove:    rerun this script with --uninstall"
