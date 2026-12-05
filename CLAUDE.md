# PeerDrop

Peer-to-peer, end-to-end encrypted file transfer. Next.js 16 app on a custom Node server
(`server/index.ts`, Socket.IO signaling and relay), run with `tsx`. See README.md and CONTRIBUTING.md.

- Dev: `npm run dev` · Checks: `npm run typecheck && npm test && npm run build`
- Never run more than one server instance: live rooms are in memory.

## PM2 Services

| Port | Name | Type |
|------|------|------|
| 3750 (`PORT` in .env) | peerdrop | Next.js + Node/Socket.IO (production, fork mode, 1 instance) |

**Terminal Commands:**
```bash
pm2 start ecosystem.config.cjs   # First time
pm2 start peerdrop / pm2 stop peerdrop
pm2 logs / pm2 status / pm2 monit
pm2 save                         # Save process list
pm2 resurrect                    # Restore saved list
./setup.sh [sub.domain]          # Install the first time, upgrade every time after
./scripts/deploy.sh              # Pull, build, restart, health-check
./scripts/setup-nginx.sh <sub.domain> [--dry-run]   # nginx site + HTTPS
```

The server is shared with other projects: restart/stop `peerdrop` by name, never `all`.

Server setup (proxy, HTTPS, firewall): docs/DEPLOY.md
