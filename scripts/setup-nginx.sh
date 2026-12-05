#!/usr/bin/env bash
# Put PeerDrop behind nginx on a subdomain, without disturbing other sites or apps on the server.
#
#   ./scripts/setup-nginx.sh peerdrop.example.com              # set up, then HTTPS via certbot
#   ./scripts/setup-nginx.sh peerdrop.example.com --dry-run    # only show checks and the config
#   ./scripts/setup-nginx.sh peerdrop.example.com --no-certbot # skip the HTTPS step
#
# Run as the user that runs PM2. As root it runs nginx and certbot directly; otherwise through sudo.
# It only ever writes its own site file, validates with `nginx -t` before reloading, and removes
# its file again if validation fails, so other sites keep working.
set -euo pipefail
cd "$(dirname "$0")/.."

DOMAIN="" DRY=0 CERTBOT=1
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --no-certbot) CERTBOT=0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *) DOMAIN="$arg" ;;
  esac
done

info() { echo "==> $*"; }
warn() { echo "warning: $*" >&2; }
die() { echo "!! $*" >&2; exit 1; }
run() { if [ "$DRY" = 1 ]; then echo "   [dry-run] $*"; else "$@"; fi; }

[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
  die "Usage: $0 <subdomain.example.com> [--dry-run] [--no-certbot] (lowercase domain)"
# Privileged steps (nginx files, reload, certbot): direct as root, via sudo otherwise.
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null || die "Run as root, or install sudo: nginx and certbot need root."
  SUDO=sudo
fi

APP=peerdrop
PORT=$(node -p "require('./ecosystem.config.cjs').apps[0].env.PORT")
HOST=$(node -p "require('./ecosystem.config.cjs').apps[0].env.HOST")
UPSTREAM_HOST=$HOST
[ "$HOST" = "0.0.0.0" ] && UPSTREAM_HOST=127.0.0.1
MARKER="managed by PeerDrop scripts/setup-nginx.sh"

# --------------------------------------------------------------------------- preflight
info "Preflight for $DOMAIN -> $UPSTREAM_HOST:$PORT"

NGINX=$(command -v nginx || true)
[ -z "$NGINX" ] && [ -x /usr/sbin/nginx ] && NGINX=/usr/sbin/nginx
[ -n "$NGINX" ] || { [ "$DRY" = 1 ] && warn "nginx not found (fine for a dry run)" || die "nginx is not installed."; }

[ -f .next/BUILD_ID ] || die "No production build yet. Run: npm ci && npm run build"

# Port: free, or already ours. Never take a port another project is using.
if command -v ss >/dev/null && ss -Hltn "sport = :$PORT" | grep -q .; then
  if curl -fs "http://127.0.0.1:$PORT/healthz" | grep -q '"store"'; then
    info "PeerDrop is already listening on port $PORT"
  else
    die "Port $PORT is used by another program. Pick a free one: set PORT=<port> in .env and run again."
  fi
fi

# PM2: don't collide with another app called 'peerdrop' from a different folder.
if command -v pm2 >/dev/null; then
  OTHER=$(pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const list = JSON.parse(s.slice(s.indexOf("[")));
        const hit = list.find((p) => p.name === process.argv[1] && p.pm2_env.pm_cwd !== process.argv[2]);
        if (hit) console.log(hit.pm2_env.pm_cwd);
      } catch {}
    });' "$APP" "$PWD")
  [ -z "$OTHER" ] || die "A PM2 app named '$APP' already runs from $OTHER. Stop or rename it first."
else
  [ "$DRY" = 1 ] && warn "pm2 not found (fine for a dry run)" || die "pm2 is not installed: npm install -g pm2"
fi

# nginx layout (Debian/Ubuntu sites-available, otherwise conf.d).
if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
  CONF=/etc/nginx/sites-available/$DOMAIN
  LINK=/etc/nginx/sites-enabled/$DOMAIN
else
  CONF=/etc/nginx/conf.d/$DOMAIN.conf
  LINK=""
fi

WRITE_CONF=1
if [ -e "$CONF" ]; then
  if $SUDO grep -q "$MARKER" "$CONF"; then
    info "$CONF already exists (from an earlier run); leaving it as is"
    WRITE_CONF=0
  else
    die "$CONF already exists and wasn't created by this script. Not touching it."
  fi
fi

if [ "$WRITE_CONF" = 1 ] && [ -d /etc/nginx ]; then
  DOMAIN_RE=${DOMAIN//./\\.}
  CLASH=$($SUDO grep -rlE "server_name[^;]*[[:space:]]${DOMAIN_RE}([[:space:]]|;)" /etc/nginx 2>/dev/null |
    grep -vxF -e "$CONF" -e "${LINK:-/nonexistent}" || true)
  [ -z "$CLASH" ] || die "$DOMAIN is already configured in: $CLASH"

  # The existing config must be valid before we add anything, or we can't tell whose fault a failure is.
  $SUDO "$NGINX" -t >/dev/null 2>&1 || die "nginx -t already fails before any change. Fix the existing config first: sudo nginx -t"
fi

# DNS (informational: certbot needs the subdomain to point at this server).
if command -v getent >/dev/null; then
  RESOLVED=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}')
  if [ -z "$RESOLVED" ]; then
    warn "$DOMAIN doesn't resolve yet. Add a DNS A record pointing to this server; certbot needs it."
  else
    info "$DOMAIN resolves to $RESOLVED"
  fi
fi

grep -qE '^TRUST_PROXY=1\b' .env 2>/dev/null ||
  warn "Set TRUST_PROXY=1 in .env (behind nginx), then: pm2 restart $APP"

# --------------------------------------------------------------------------- app
if command -v pm2 >/dev/null && pm2 describe "$APP" >/dev/null 2>&1; then
  info "PM2 app '$APP' already exists"
else
  info "Starting PeerDrop under PM2 on $HOST:$PORT"
  run pm2 start ecosystem.config.cjs
  run pm2 save
fi

# --------------------------------------------------------------------------- nginx site
LISTEN_V6=""
if command -v ss >/dev/null && ss -Hltn 'sport = :80' | grep -q '\[::\]'; then
  LISTEN_V6="    listen [::]:80;"
fi

render() {
  cat <<EOF
# PeerDrop at $DOMAIN: $MARKER.
# Safe to edit by hand; the script never overwrites an existing file.

# Own variable name: many servers already define \$connection_upgrade, and a second
# definition would make nginx -t fail for every site.
map \$http_upgrade \$peerdrop_connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
$LISTEN_V6
    server_name $DOMAIN;

    location / {
        proxy_pass http://$UPSTREAM_HOST:$PORT;
        proxy_http_version 1.1;

        # WebSockets (signaling and the encrypted relay use /socket.io/).
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$peerdrop_connection_upgrade;

        # PeerDrop's origin check compares against Host.
        proxy_set_header Host \$host;
        # Overwrite, don't append: with TRUST_PROXY=1 PeerDrop trusts the first address here.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;

        # Long-lived connections: transfers can run for a long time.
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;

        # No uploads go through HTTP (files move over WebRTC or the WebSocket relay).
        client_max_body_size 1m;
    }
}
EOF
}

if [ "$WRITE_CONF" = 1 ]; then
  if [ "$DRY" = 1 ]; then
    info "Would write $CONF${LINK:+ (and link $LINK)}:"
    render | sed 's/^/   | /'
  else
    TMP=$(mktemp)
    trap 'rm -f "$TMP"' EXIT
    render > "$TMP"
    info "Writing $CONF"
    $SUDO install -m 644 "$TMP" "$CONF"
    [ -n "$LINK" ] && $SUDO ln -sfn "$CONF" "$LINK"
    if ! $SUDO "$NGINX" -t; then
      $SUDO rm -f "$CONF" ${LINK:+"$LINK"}
      die "nginx rejected the new site, so it was removed again. Other sites are untouched."
    fi
    info "Reloading nginx (other sites keep running)"
    $SUDO systemctl reload nginx 2>/dev/null || $SUDO "$NGINX" -s reload
  fi
fi

# --------------------------------------------------------------------------- HTTPS
if [ "$CERTBOT" = 1 ]; then
  if [ -e "$CONF" ] && $SUDO grep -q "ssl_certificate" "$CONF"; then
    info "HTTPS is already configured for $DOMAIN"
  elif command -v certbot >/dev/null; then
    info "Requesting a certificate for $DOMAIN (certbot edits only this site's file)"
    run $SUDO certbot --nginx -d "$DOMAIN" --redirect
  else
    warn "certbot isn't installed. Install it (Ubuntu: sudo apt install certbot python3-certbot-nginx), then run:"
    warn "  sudo certbot --nginx -d $DOMAIN --redirect"
  fi
fi

# --------------------------------------------------------------------------- verify
[ "$DRY" = 1 ] && { info "Dry run complete: nothing was changed."; exit 0; }

info "Checking through nginx"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $DOMAIN" "http://127.0.0.1/healthz" || true)
case "$CODE" in
  200 | 301 | 308) info "nginx routes $DOMAIN to PeerDrop (HTTP $CODE)" ;;
  *) warn "Unexpected HTTP $CODE from nginx for $DOMAIN; check: sudo nginx -t && pm2 logs $APP" ;;
esac
if curl -fs "https://$DOMAIN/healthz" >/dev/null 2>&1; then
  info "Live: https://$DOMAIN"
else
  warn "https://$DOMAIN isn't reachable yet (DNS or certificate pending?)."
fi
