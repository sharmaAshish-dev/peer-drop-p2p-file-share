#!/usr/bin/env bash
# PeerDrop: one command to install or upgrade on a Linux server (PM2 + optional nginx/HTTPS).
#
# Fresh server (downloads PeerDrop, installs, serves your subdomain over HTTPS):
#   curl -fsSL https://raw.githubusercontent.com/sharmaAshish-dev/peer-drop-p2p-file-share/main/setup.sh | bash -s -- peerdrop.example.com
#
# From a checkout (first run installs, every later run upgrades):
#   ./setup.sh peerdrop.example.com     # with nginx + HTTPS for that subdomain
#   ./setup.sh                          # app only (PM2 on 127.0.0.1:$PORT), no nginx
#
# Options:
#   --dir <path>     where to install when not run from a checkout
#                    (default: /var/www/peerdrop as root, ~/peerdrop otherwise)
#   --branch <name>  git branch to install (default: main)
#   --no-nginx       never touch nginx/certbot, even if a domain is given
#
# Safe on a server shared with other apps: it only manages the PM2 app named "peerdrop" (never
# "restart all"), never overwrites an existing .env, and nginx changes go through
# scripts/setup-nginx.sh, which writes only its own site file and validates with `nginx -t` first.
set -euo pipefail

# Everything runs inside main(), called on the last line: with `curl ... | bash` the shell then has the
# whole script before anything runs, so commands that read stdin (npm, git) can't swallow the rest of it.
main() {

REPO_URL="https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share.git"
APP=peerdrop
NODE_MIN="20.9.0"

DOMAIN="" DIR="" BRANCH=main NGINX=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir needs a path}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch needs a name}"; shift 2 ;;
    --no-nginx) NGINX=0; shift ;;
    -h | --help) sed -n '2,20p' "${BASH_SOURCE[0]:-/dev/null}" 2>/dev/null || true; exit 0 ;;
    -*) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
    *) DOMAIN="$1"; shift ;;
  esac
done

step() { printf '\n\033[1;36m==>\033[0m %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m!!\033[0m %s\n' "$*" >&2; exit 1; }

if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
  die "\"$DOMAIN\" isn't a valid lowercase domain, e.g. peerdrop.example.com"
fi

# ------------------------------------------------------------------ prerequisites
step "Checking prerequisites"
for bin in git curl; do command -v "$bin" >/dev/null || die "$bin is not installed. Install it (Ubuntu: apt install $bin) and run again."; done
command -v node >/dev/null || die "Node.js is not installed. PeerDrop needs Node $NODE_MIN or newer (22 LTS recommended): https://nodejs.org"
NODE_VER=$(node -p 'process.versions.node')
node -e '
  const [a, b] = [process.argv[1], process.argv[2]].map((v) => v.split(".").map(Number));
  process.exit(a[0] !== b[0] ? (a[0] > b[0] ? 0 : 1) : a[1] !== b[1] ? (a[1] > b[1] ? 0 : 1) : a[2] >= b[2] ? 0 : 1);
' "$NODE_VER" "$NODE_MIN" || die "Node $NODE_VER is too old: PeerDrop needs $NODE_MIN or newer (22 LTS recommended)."
info "node $NODE_VER, npm $(npm -v)"
if ! command -v pm2 >/dev/null; then
  info "PM2 not found; installing it globally (npm install -g pm2)"
  npm install -g pm2 >/dev/null || die "Could not install PM2. Run: npm install -g pm2"
fi
info "pm2 $(pm2 -v 2>/dev/null | tail -n 1)"

# ------------------------------------------------------------------ locate or fetch the code
# Where an existing PeerDrop runs (empty if none): the one-liner then upgrades that install.
PM2_CWD=""
if pm2 describe "$APP" >/dev/null 2>&1; then
  PM2_CWD=$(pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try { const p = JSON.parse(s.slice(s.indexOf("["))).find((x) => x.name === process.argv[1]); if (p) console.log(p.pm2_env.pm_cwd); } catch {}
    });' "$APP")
fi
same_dir() { [ "$(cd "$1" 2>/dev/null && pwd -P)" = "$(cd "$2" 2>/dev/null && pwd -P)" ]; }

is_checkout() { [ -f "$1/ecosystem.config.cjs" ] && [ -d "$1/.git" ] && grep -q '"name": "peerdrop"' "$1/package.json" 2>/dev/null; }

HERE=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fi

if [ -n "$HERE" ] && is_checkout "$HERE" && [ -z "$DIR" ]; then
  ROOT="$HERE"
else
  if [ -z "$DIR" ] && [ -n "$PM2_CWD" ]; then
    DIR="$PM2_CWD" # already installed: upgrade it in place
  fi
  [ -n "$DIR" ] || { if [ "$(id -u)" -eq 0 ]; then DIR=/var/www/peerdrop; else DIR="$HOME/peerdrop"; fi; }
  if [ -n "$PM2_CWD" ] && ! same_dir "$PM2_CWD" "$DIR"; then
    die "PeerDrop already runs from $PM2_CWD. Upgrade that one (cd $PM2_CWD && ./setup.sh), or stop it first: pm2 delete $APP"
  fi
  if is_checkout "$DIR"; then
    ROOT="$DIR"
  elif [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    die "$DIR exists and isn't a PeerDrop checkout. Choose another folder with --dir <path>."
  else
    step "Downloading PeerDrop into $DIR"
    mkdir -p "$(dirname "$DIR")"
    git clone --branch "$BRANCH" "$REPO_URL" "$DIR"
    ROOT="$DIR"
  fi
fi
cd "$ROOT"
info "PeerDrop folder: $ROOT"

# ------------------------------------------------------------------ install or upgrade?
if [ -n "$PM2_CWD" ]; then
  same_dir "$PM2_CWD" "$ROOT" || die "PeerDrop already runs from $PM2_CWD, not $ROOT. Run setup.sh there, or stop it first: pm2 delete $APP"
  MODE=upgrade
elif pm2 describe "$APP" >/dev/null 2>&1; then
  MODE=upgrade # registered, but PM2 didn't report its folder: never start a second copy
else
  MODE=install
fi

if [ "$MODE" = upgrade ]; then
  # ---------------------------------------------------------------- upgrade
  step "PeerDrop is already installed: upgrading"
  info "A restart ends live transfers (their peers are told the server restarted). Other PM2 apps are not touched."
  ./scripts/deploy.sh
  if [ -n "$DOMAIN" ] && [ "$NGINX" = 1 ]; then
    # Idempotent: leaves an existing PeerDrop site alone, adds it if missing.
    ./scripts/setup-nginx.sh "$DOMAIN"
  fi
else
  # ---------------------------------------------------------------- install
  step "Installing PeerDrop"
  if [ ! -f .env ]; then
    cp .env.example .env
    chmod 600 .env
    info "Created .env from .env.example (edit it later for Firebase, TURN or a different port)"
  else
    info "Keeping your existing .env"
  fi
  if [ -n "$DOMAIN" ] && [ "$NGINX" = 1 ] && ! grep -qE '^TRUST_PROXY=1\b' .env; then
    # Behind nginx the real client address comes from X-Forwarded-For.
    if grep -qE '^TRUST_PROXY=' .env; then sed -i.bak 's/^TRUST_PROXY=.*/TRUST_PROXY=1/' .env && rm -f .env.bak; else echo 'TRUST_PROXY=1' >> .env; fi
    info "Set TRUST_PROXY=1 in .env (behind nginx)"
  fi

  PORT=$(node -p "require('./ecosystem.config.cjs').apps[0].env.PORT")
  if command -v ss >/dev/null && ss -Hltn "sport = :$PORT" | grep -q .; then
    die "Port $PORT is already used by another program. Set a free one with PORT=<port> in $ROOT/.env and run again."
  fi

  step "Installing dependencies"
  npm ci
  step "Building"
  npm run build

  if [ -n "$DOMAIN" ] && [ "$NGINX" = 1 ]; then
    step "Starting PeerDrop and serving https://$DOMAIN through nginx"
    ./scripts/setup-nginx.sh "$DOMAIN" # starts the PM2 app, writes the nginx site, runs certbot, verifies
  else
    step "Starting PeerDrop under PM2"
    pm2 start ecosystem.config.cjs
    pm2 save >/dev/null
  fi

  step "Health check on 127.0.0.1:$PORT"
  ok=0
  for _ in $(seq 1 30); do
    if curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null; then ok=1; break; fi
    sleep 1
  done
  if [ "$ok" != 1 ]; then
    pm2 logs "$APP" --lines 40 --nostream >&2 || true
    die "PeerDrop didn't answer on port $PORT within 30 s. Logs are above."
  fi
  info "Healthy: $(curl -fs "http://127.0.0.1:$PORT/healthz")"

  # Start on boot. Only print the command if PM2's boot service isn't set up yet.
  if command -v systemctl >/dev/null && ! systemctl list-unit-files 2>/dev/null | grep -q "^pm2-$(id -un)\.service"; then
    warn "PM2 doesn't start on boot yet. Run this once (it prints one more command to run):"
    warn "  pm2 startup && pm2 save"
  fi
fi

# ------------------------------------------------------------------ done
step "Done: PeerDrop $(node -p 'require("./package.json").version') ($(git rev-parse --short HEAD)) is $([ "$MODE" = install ] && echo installed || echo upgraded)"
if [ -n "$DOMAIN" ]; then info "Open: https://$DOMAIN"; else info "Running on 127.0.0.1:$(node -p "require('./ecosystem.config.cjs').apps[0].env.PORT") (put a proxy in front, or run ./setup.sh <your.domain>)"; fi
info "Upgrade later with the same command: cd $ROOT && ./setup.sh${DOMAIN:+ $DOMAIN}"
info "Logs: pm2 logs $APP · Status: pm2 status"
}

main "$@"
