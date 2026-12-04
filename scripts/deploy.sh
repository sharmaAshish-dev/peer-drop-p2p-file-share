#!/usr/bin/env bash
# Update PeerDrop on this server: pull, install, build, restart under PM2, then health-check.
# Usage (from anywhere): ./scripts/deploy.sh
#
# A restart ends live transfers (rooms are held in memory); connected clients are told the
# server restarted. Deploy when it's quiet.
set -euo pipefail
cd "$(dirname "$0")/.."

APP=peerdrop
PORT=$(node -p "require('./ecosystem.config.cjs').apps[0].env.PORT")
OLD=$(git rev-parse HEAD)

echo "==> Pulling latest code"
git pull --ff-only
NEW=$(git rev-parse HEAD)

if [ -d node_modules ] && git diff --quiet "$OLD" "$NEW" -- package.json package-lock.json; then
  # Dependencies unchanged: build while the old version keeps serving, then a quick restart.
  echo "==> Dependencies unchanged; building"
  npm run build
else
  # Reinstalling under a running server can crash it mid-deploy, so stop it first.
  echo "==> Dependencies changed; stopping $APP, installing and building"
  pm2 stop "$APP" >/dev/null 2>&1 || true
  npm ci
  npm run build
fi

echo "==> Starting $APP"
pm2 startOrRestart ecosystem.config.cjs --update-env
pm2 save >/dev/null

echo "==> Health check on 127.0.0.1:$PORT"
for _ in $(seq 1 30); do
  if curl -fs "http://127.0.0.1:$PORT/healthz"; then
    echo
    echo "==> Deployed $(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 1
done

echo "!! Health check failed after 30 s. Recent logs:" >&2
pm2 logs "$APP" --lines 40 --nostream >&2 || true
exit 1
