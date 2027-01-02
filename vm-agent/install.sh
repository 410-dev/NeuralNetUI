#!/usr/bin/env bash
# NeuralNetUI virtual computer installer (Linux: LXC, Docker, bare metal; macOS).
#
#   curl -fsSL __NNUI_ORIGIN__/api/vm/install | bash -s -- --full --code XXXX-XXXX-XXXX
#
# Copy the command from NeuralNetUI (Settings > Computer): it carries a one-time code that connects this computer to
# your account. The computer calls NeuralNetUI, so it needs no open port, tunnel or address. Asks for sudo by itself.
#
# What to install
#   --full               Full Computer: a desktop with Google Chrome (Docker, or directly on a fresh Ubuntu/Debian)
#   --light              shell, files and a headless browser (the default)
#   --gui                on a computer you already use: also screen, mouse and keyboard
# Options
#   --code CODE          one-time code from NeuralNetUI
# Running it again without --code updates the computer; its connection, files and programs stay.
#   --name NAME          name shown in NeuralNetUI (default: the host name)
#   --docker / --native  with --full: force one of the two ways to install
# Connecting by address and key instead (no --code)
#   --key KEY            access key (default: a new random key, printed at the end)
#   --port PORT          port to listen on (default 8765)
#   --bind ADDRESS       address to listen on (default 127.0.0.1; use 0.0.0.0 to reach it from other machines)
#   --tunnel-token TEXT  Cloudflare Tunnel token, or the whole "cloudflared service install <token>" command
#   --gui                install screen and input tools (xdotool, ImageMagick; cliclick on macOS)
#   --no-browser         skip the Obscura headless browser
#   --no-service         install only; do not register or start a service (containers)
#   --from URL           NeuralNetUI address to download the server from (default: the one this script came from)
set -euo pipefail

NNUI_ORIGIN="__NNUI_ORIGIN__"
KEY="" PORT=8765 BIND=127.0.0.1 TUNNEL="" GUI=0 BROWSER=1 SERVICE=1 FULL=0 CODE="" NAME="" HOW=""
# The Full Computer version this NeuralNetUI was made with.
FC_REPO=https://github.com/410-dev/FullComputer FC_REF=9dd89b2b184b0ccdd67ba0d3498fccde9cc31967
# Programs of others that this installs: fixed versions, checked against these SHA-256 sums (the Dockerfile has the same).
OBSCURA_VERSION=v0.3.0 CLOUDFLARED_VERSION=2026.12.2
sum_of() {
  case "$1" in
    obscura-x86_64-linux) echo 193a552e1a50cdc440bd126d6c1aaa71126b11cb4395bd3b579daa81b320f2a0 ;;
    obscura-aarch64-linux) echo 7822fc44dbc4767d84eafbf1055cafa6f5d69c5a218177c978581211339ad122 ;;
    obscura-x86_64-macos) echo 79c75c159ea1dbcd426916810562ef71350ee19c631b2f5de7d2fc135cdbf227 ;;
    obscura-aarch64-macos) echo b1c2d6c0015020f18c755df8d26cd2cf6f1daa58b3d64a1a0913057122c585f5 ;;
    cloudflared-amd64) echo 758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2 ;;
    cloudflared-arm64) echo 4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947 ;;
  esac
}
ARGS=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    --key) KEY="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --bind) BIND="$2"; shift 2 ;;
    --tunnel-token) TUNNEL="$2"; shift 2 ;;
    --gui) GUI=1; shift ;;
    --full) FULL=1; shift ;;
    --light) FULL=0; shift ;;
    --code) CODE="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --docker) HOW=docker; shift ;;
    --native) HOW=native; shift ;;
    --no-browser) BROWSER=0; shift ;;
    --no-service) SERVICE=0; shift ;;
    --from) NNUI_ORIGIN="$2"; shift 2 ;;
    -h|--help) sed -n '2,30p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
# check FILE NAME: macOS has shasum, Linux sha256sum.
check() {
  local sum; if command -v sha256sum >/dev/null; then sum="$(sha256sum < "$1")"; else sum="$(shasum -a 256 < "$1")"; fi
  [ -n "$(sum_of "$2")" ] && [ "${sum%% *}" = "$(sum_of "$2")" ] || { rm -f "$1"; fail "The download of $2 is not the file that was expected, so it was not installed."; }
}

# Piped into bash there is nothing to restart with sudo, so the script is fetched again and run from a file.
if [ "$(uname -s)" = Linux ] && [ "$(id -u)" != 0 ]; then
  command -v sudo >/dev/null || fail "Run this as root (sudo is not installed)."
  self="$(mktemp)"; curl -fsSL "$NNUI_ORIGIN/api/vm/install" -o "$self" || fail "Could not download the installer from $NNUI_ORIGIN."
  say "Administrator rights are needed; sudo may ask for your password"
  exec sudo DISPLAY="${DISPLAY:-}" XAUTHORITY="${XAUTHORITY:-}" bash "$self" ${ARGS[@]+"${ARGS[@]}"}
fi

OS="$(uname -s)"; ARCH="$(uname -m)"
case "$ARCH" in x86_64|amd64) ARCH=x86_64; CF_ARCH=amd64 ;; aarch64|arm64) ARCH=aarch64; CF_ARCH=arm64 ;; *) fail "Unsupported CPU: $ARCH" ;; esac

# A token may be pasted alone or inside the whole command Cloudflare shows; keep only the token.
if [ -n "$TUNNEL" ]; then
  TUNNEL="$(printf '%s' "$TUNNEL" | grep -oE 'eyJ[A-Za-z0-9_=-]{20,}' | head -n1 || true)"
  [ -n "$TUNNEL" ] || fail "No Cloudflare Tunnel token found in --tunnel-token."
fi

# --join on the server file: a computer trades its one-time code for its own secret. Without --stage it is spent.
join_args() { printf '%s\0' --join "$NNUI_ORIGIN" --code "$CODE"; [ -z "$NAME" ] || printf '%s\0' --name "$NAME"; }

if [ "$FULL" = 1 ]; then
  [ "$OS" = Linux ] || fail "Full Computer runs on Linux (or in Docker on a Linux machine). On a Mac, choose the Mac option in NeuralNetUI."
  if [ -z "$HOW" ]; then
    if docker compose version >/dev/null 2>&1 && docker info >/dev/null 2>&1; then HOW=docker
    elif grep -qiE '^ID(_LIKE)?=.*(ubuntu|debian)' /etc/os-release; then HOW=native
    else fail "Install Docker first (https://docs.docker.com/engine/install/), then run the command again."; fi
  fi
  mkdir -p /opt; DIR=/opt/full-computer
  free_mb=$(df -Pm /opt | awk 'NR==2 {print $4}')
  need_mb=3500; [ "$HOW" = native ] || need_mb=8000
  [ -d "$DIR/.git" ] || [ "$free_mb" -ge "$need_mb" ] || fail "Full Computer needs about $((need_mb / 1000)) GB of free disk space; there are ${free_mb} MB."
  if ! command -v git >/dev/null || ! command -v python3 >/dev/null; then
    command -v apt-get >/dev/null || fail "Install git and python3 first."
    say "Installing git and python3"; export DEBIAN_FRONTEND=noninteractive; apt-get update -qq; apt-get install -y -qq git python3 ca-certificates >/dev/null
  fi
  say "Downloading Full Computer to $DIR"
  [ -d "$DIR/.git" ] || git init -q "$DIR"
  git -C "$DIR" fetch -q --depth 1 "$FC_REPO" "$FC_REF" && git -C "$DIR" checkout -q -f FETCH_HEAD || fail "Could not download Full Computer."
  git -C "$DIR" submodule update -q --init --depth 1 || git -C "$DIR" submodule update -q --init
  curl -fsSL "$NNUI_ORIGIN/api/vm/server.py" -o "$DIR/vm-source/neuralnetui_vm.py" || fail "Could not download the server from $NNUI_ORIGIN."
  mapfile -d '' joining < <(join_args)
  # A wrong or used code shows here, before the long part.
  [ -z "$CODE" ] || python3 "$DIR/vm-source/neuralnetui_vm.py" "${joining[@]}" --stage installing
  if [ "$HOW" = docker ]; then
    say "Building and starting Full Computer in Docker (this takes 5 to 15 minutes)"
    [ -f "$DIR/.env" ] || printf 'TZ=%s\n' "$(cat /etc/timezone 2>/dev/null || echo UTC)" > "$DIR/.env"
    # Docker shows the host's memory even where this machine (an LXC, say) has less.
    sed -i -e '/^FC_MEMORY_MB=/d' -e '$a\' "$DIR/.env"; printf 'FC_MEMORY_MB=%s\n' "$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)" >> "$DIR/.env"
    (cd "$DIR" && docker compose up -d --build) || fail "Full Computer could not be started. The messages above say why."
    for _ in $(seq 60); do docker exec full-computer test -s /var/lib/full-computer/vm-key 2>/dev/null && break; sleep 2; done
    [ -z "$CODE" ] || docker exec -e NNUI_VM_LINK_FILE=/var/lib/full-computer/link.json full-computer python3 /usr/local/lib/full-computer/neuralnetui_vm.py "${joining[@]}" --name "${NAME:-$(hostname)}" --kind full
  else
    say "Installing Full Computer on this computer (this takes 5 to 15 minutes)"
    FC_FROM_NEURALNETUI=1 bash "$DIR/install.sh" --vm-source "$DIR/vm-source/neuralnetui_vm.py" || fail "Full Computer could not be installed. The messages above say why."
    [ -z "$CODE" ] || NNUI_VM_LINK_FILE=/var/lib/full-computer/link.json python3 /usr/local/lib/full-computer/neuralnetui_vm.py "${joining[@]}" --kind full
  fi
  exit 0
fi

if [ "$OS" = Linux ]; then
  PREFIX=/opt/neuralnetui-vm; CONF_DIR=/etc/neuralnetui-vm; DATA=/var/lib/neuralnetui-vm
  say "Installing packages"
  packages="python3 curl ca-certificates tar util-linux passwd"
  [ "$GUI" = 1 ] && packages="$packages xdotool imagemagick"
  if command -v apt-get >/dev/null; then export DEBIAN_FRONTEND=noninteractive; apt-get update -qq; apt-get install -y -qq $packages >/dev/null
  elif command -v dnf >/dev/null; then dnf install -y -q $(echo "$packages" | sed 's/imagemagick/ImageMagick/') >/dev/null
  elif command -v apk >/dev/null; then apk add -q python3 curl ca-certificates tar util-linux shadow $([ "$GUI" = 1 ] && echo "xdotool imagemagick")
  else command -v python3 >/dev/null || fail "Install python3 first."; fi
elif [ "$OS" = Darwin ]; then
  PREFIX="$HOME/Library/Application Support/NeuralNetUI-VM"; CONF_DIR="$PREFIX"; DATA="$PREFIX/data"
  command -v python3 >/dev/null || fail "Install python3 first (xcode-select --install)."
  if [ "$GUI" = 1 ]; then command -v cliclick >/dev/null || { command -v brew >/dev/null && brew install cliclick || echo "Install cliclick (brew install cliclick) for mouse and keyboard control."; }; fi
else
  fail "Unsupported system: $OS (Linux and macOS are supported)."
fi
mkdir -p "$PREFIX/bin" "$CONF_DIR" "$DATA"

say "Downloading the server from $NNUI_ORIGIN"
curl -fsSL "$NNUI_ORIGIN/api/vm/server.py" -o "$PREFIX/neuralnetui_vm.py" || fail "Could not download the server from $NNUI_ORIGIN."
chmod 755 "$PREFIX/neuralnetui_vm.py"
if [ -n "$CODE" ]; then
  # macOS ships bash 3.2, which has no mapfile
  joining=(--config "$CONF_DIR/config.json" --join "$NNUI_ORIGIN" --code "$CODE"); [ -z "$NAME" ] || joining+=(--name "$NAME")
  python3 "$PREFIX/neuralnetui_vm.py" "${joining[@]}" --stage installing
fi

if [ "$BROWSER" = 1 ]; then
  say "Installing the Obscura browser (stealth build with rendering)"
  target=$([ "$OS" = Darwin ] && echo macos || echo linux)
  tmp="$(mktemp -d)"
  curl -fsSL "https://github.com/h4ckf0r0day/obscura/releases/download/$OBSCURA_VERSION/obscura-$ARCH-$target-stealth.tar.gz" -o "$tmp/obscura.tgz" || fail "Could not download Obscura."
  check "$tmp/obscura.tgz" "obscura-$ARCH-$target"
  tar -xzf "$tmp/obscura.tgz" -C "$PREFIX/bin" --no-same-owner; chmod 755 "$PREFIX/bin/obscura" "$PREFIX/bin/obscura-worker" 2>/dev/null || true
  rm -rf "$tmp"
  [ "$OS" = Darwin ] && xattr -dr com.apple.quarantine "$PREFIX/bin" 2>/dev/null || true
fi

# Installing again keeps the key, so a connection made by address and key goes on working.
[ -n "$KEY" ] || KEY="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("key",""))' "$CONF_DIR/config.json" 2>/dev/null || true)"
[ -n "$KEY" ] || KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
cat > "$CONF_DIR/config.json" <<JSON
{"key": "$KEY", "bind": "$BIND", "port": $PORT, "home": "$DATA", "obscura": "$PREFIX/bin/obscura", "stealth": true}
JSON
chmod 600 "$CONF_DIR/config.json"

if [ -n "$TUNNEL" ]; then
  say "Installing Cloudflare Tunnel"
  if ! command -v cloudflared >/dev/null; then
    if [ "$OS" = Darwin ]; then command -v brew >/dev/null && brew install cloudflared || fail "Install cloudflared (brew install cloudflared)."
    else
      tmp="$(mktemp -d)"
      curl -fsSL "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-linux-$CF_ARCH" -o "$tmp/cloudflared" || fail "Could not download cloudflared."
      check "$tmp/cloudflared" "cloudflared-$CF_ARCH"
      install -m 755 "$tmp/cloudflared" /usr/local/bin/cloudflared; rm -rf "$tmp"
    fi
  fi
fi

if [ -n "$CODE" ]; then
  kind=light; { [ "$GUI" = 1 ] || [ "$OS" = Darwin ]; } && kind=host
  python3 "$PREFIX/neuralnetui_vm.py" "${joining[@]}" --kind "$kind"
fi

has_systemd() { [ -d /run/systemd/system ] && command -v systemctl >/dev/null; }

if [ "$SERVICE" = 1 ] && [ "$OS" = Linux ] && has_systemd; then
  say "Registering the systemd service"
  display=""; [ "$GUI" = 1 ] && [ -n "${DISPLAY:-}" ] && display="Environment=DISPLAY=$DISPLAY"
  [ -n "$display" ] && [ -n "${XAUTHORITY:-}" ] && display="$display
Environment=XAUTHORITY=$XAUTHORITY"
  cat > /etc/systemd/system/neuralnetui-vm.service <<UNIT
[Unit]
Description=NeuralNetUI virtual computer
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/bin/env python3 $PREFIX/neuralnetui_vm.py --config $CONF_DIR/config.json
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
$display
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload; systemctl enable neuralnetui-vm.service >/dev/null 2>&1; systemctl restart neuralnetui-vm.service
  [ -n "$TUNNEL" ] && { cloudflared service uninstall >/dev/null 2>&1 || true; cloudflared service install "$TUNNEL"; }
elif [ "$SERVICE" = 1 ] && [ "$OS" = Darwin ]; then
  say "Registering the launchd agent"
  plist="$HOME/Library/LaunchAgents/dev.neuralnetui.vm.plist"; mkdir -p "$(dirname "$plist")"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.neuralnetui.vm</string>
  <key>ProgramArguments</key><array><string>/usr/bin/env</string><string>python3</string><string>$PREFIX/neuralnetui_vm.py</string><string>--config</string><string>$CONF_DIR/config.json</string></array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$DATA/server.log</string>
</dict></plist>
PLIST
  launchctl unload "$plist" 2>/dev/null || true; launchctl load "$plist"
  [ -n "$TUNNEL" ] && { sudo cloudflared service install "$TUNNEL" || echo "Run: sudo cloudflared service install <token>"; }
else
  say "No service manager here (or --no-service). Start it with:"
  echo "  python3 $PREFIX/neuralnetui_vm.py --config $CONF_DIR/config.json"
  [ -n "$TUNNEL" ] && echo "  cloudflared tunnel --no-autoupdate run --token <token>"
fi

[ -n "$CODE" ] && { say "Done"; exit 0; }
cat <<DONE

NeuralNetUI virtual computer is installed.
  Address:  http://$BIND:$PORT/mcp   (through a tunnel: https://<your hostname>/mcp)
  Key:      $KEY

In NeuralNetUI, open Settings > MCP > Virtual computer and enter the address and key.
DONE
