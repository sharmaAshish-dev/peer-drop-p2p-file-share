# Deploying PeerDrop with PM2 and nginx

This guide runs PeerDrop on your own Linux server under [PM2](https://pm2.keymetrics.io/), behind
nginx on a subdomain, **alongside other projects already on that server**. Examples use
`peerdrop.example.com`; use your own subdomain.

```
browser ──HTTPS/WSS──▶ nginx :443 (peerdrop.example.com) ──▶ PeerDrop (PM2) 127.0.0.1:3750
                       nginx :443 (your other sites)     ──▶ your other apps (untouched)
```

HTTPS is required: browsers only allow the encryption and WebRTC APIs PeerDrop uses on secure
origins.

## Quick start: one command to install or upgrade

Point your subdomain's DNS `A` record at the server, make sure Node.js 20.9+ (22 LTS recommended), git and
nginx are installed, then run on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/sharmaAshish-dev/peer-drop-p2p-file-share/main/setup.sh | bash -s -- peerdrop.example.com
```

The first run downloads PeerDrop (to `/var/www/peerdrop` as root, `~/peerdrop` otherwise), creates `.env`
(with `TRUST_PROXY=1`), installs PM2 if missing, builds, starts the `peerdrop` PM2 app, sets up the nginx site
and HTTPS for your subdomain, and checks `/healthz`.

**Every later run upgrades** the existing install: pull, reinstall dependencies only if they changed, build,
restart only `peerdrop`, health check. Run it the same way, or from the folder: `./setup.sh peerdrop.example.com`.

| Option | Effect |
|---|---|
| *(no domain)* | App only on `127.0.0.1:3750`, no nginx |
| `--dir <path>` | Install somewhere else |
| `--branch <name>` | Install a different branch |
| `--no-nginx` | Never touch nginx or certbot |

It never overwrites an existing `.env`, never restarts other PM2 apps, and refuses to start a second copy if
PeerDrop already runs from another folder. Prefer to read a script before running it? Download it first:
`curl -fsSLO https://raw.githubusercontent.com/sharmaAshish-dev/peer-drop-p2p-file-share/main/setup.sh`, then
`bash setup.sh peerdrop.example.com`.

The sections below are the same steps done by hand.

## How this stays out of your other projects' way

| Shared resource | What PeerDrop does |
|---|---|
| **Port** | Defaults to **3750** (not 3000), bound to `127.0.0.1` only. Change it with `PORT=` in `.env`; the setup script refuses to use a port another program holds. |
| **PM2** | One process named `peerdrop`. `pm2 restart all` would also restart your other apps, so use `pm2 restart peerdrop`. |
| **nginx** | One new site file for your subdomain only. It uses its own `$peerdrop_connection_upgrade` variable (a second `$connection_upgrade` map is a common cause of `nginx -t` failures), never sets `default_server`, and is validated with `nginx -t` before reload. If validation fails, the file is removed again. |
| **Certificates** | `certbot --nginx -d <subdomain>` only edits PeerDrop's site file. |
| **CPU, memory, bandwidth** | About 100–150 MB of memory idle and near-zero CPU. Direct transfers don't touch the server; relayed ones do (see the end of this guide). |

## 1. Prerequisites

- Node.js 22 LTS (20.9+ works), git, nginx
- PM2: `npm install -g pm2` (skip if your other projects already use it)
- certbot with the nginx plugin (Ubuntu: `sudo apt install certbot python3-certbot-nginx`)
- **DNS:** an `A` record for your subdomain pointing to the server's public IP (and `AAAA` if you
  use IPv6). Set it first; certbot needs it.

## 2. Get the code and build

Run these as the same user that runs your other PM2 apps (root works too):

```bash
git clone https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share.git ~/peerdrop
cd ~/peerdrop
npm ci
npm run build
```

## 3. Configure

```bash
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

| Setting | Value |
|---|---|
| `PORT` | A free port. The default 3750 is usually free; check with `ss -ltn` |
| `TRUST_PROXY` | `1` (behind nginx) |
| `ALLOWED_ORIGINS` | Leave empty: same origin as your subdomain |
| `RELAY_MBPS` | Lower it to limit relay bandwidth (default 25) |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Optional; without it, metadata is kept in memory |

PM2, the deploy script and the nginx setup all read `PORT` from `.env`, so it's set in one place.

## 4. Preview, then set up nginx and HTTPS

First see what will happen. A dry run runs every check and prints the nginx config without changing
anything:

```bash
./scripts/setup-nginx.sh peerdrop.example.com --dry-run
```

Then run it for real:

```bash
./scripts/setup-nginx.sh peerdrop.example.com
```

It:

1. checks the port is free (or already PeerDrop), that no other PM2 app is called `peerdrop`, that
   no existing nginx file already serves your subdomain, and that the current nginx config is valid;
2. starts PeerDrop under PM2 and saves the process list;
3. writes `/etc/nginx/sites-available/peerdrop.example.com` (linked into `sites-enabled`), or
   `/etc/nginx/conf.d/peerdrop.example.com.conf` on distributions without `sites-available`;
4. runs `nginx -t`, then reloads nginx. If the test fails, it deletes its file again and stops, so
   your other sites keep their current config;
5. runs `certbot --nginx -d peerdrop.example.com --redirect` for HTTPS (skip with `--no-certbot`);
6. checks that nginx routes to PeerDrop and that `https://peerdrop.example.com` answers.

Re-running it is safe: an existing PeerDrop site file is left as is.

Then make PM2 start on boot, if your server doesn't already:

```bash
pm2 startup     # prints one command to run with sudo
pm2 save
pm2 install pm2-logrotate   # skip if already installed for your other apps
```

### Setting up nginx by hand instead

If you'd rather not run the script, create the site file yourself (adjust the domain and port),
then `sudo nginx -t && sudo systemctl reload nginx` and `sudo certbot --nginx -d <subdomain> --redirect`:

```nginx
map $http_upgrade $peerdrop_connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name peerdrop.example.com;

    location / {
        proxy_pass http://127.0.0.1:3750;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $peerdrop_connection_upgrade;
        proxy_set_header Host $host;
        # Overwrite, don't append: PeerDrop trusts the first address here when TRUST_PROXY=1.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
        client_max_body_size 1m;
    }
}
```

## 5. Firewall

Your server likely already allows 80 and 443 for the other sites. PeerDrop's port is bound to
`127.0.0.1`, so it isn't reachable from outside and needs no firewall rule.

## 6. Check it works

1. `https://peerdrop.example.com/healthz` returns `{"ok":true,...}`.
2. Your other sites still load.
3. Open PeerDrop, drop a file, open the session and open the link on another device, ideally on a
   different network (e.g. a phone on mobile data). The PROTOCOL tile shows `WEBRTC / UDP` for
   direct transfers and `RELAY / WSS` when the relay was needed.

## 7. Updating

```bash
cd ~/peerdrop
./scripts/deploy.sh
```

It pulls, reinstalls dependencies only if they changed (stopping PeerDrop first in that case),
builds, restarts **only** the `peerdrop` PM2 app and checks `/healthz`. A restart ends live PeerDrop
transfers (receivers are told the server restarted); your other apps aren't touched.

## 8. Day to day

| Task | Command |
|---|---|
| Status | `pm2 status` |
| Logs (live) | `pm2 logs peerdrop` |
| Recent logs | `pm2 logs peerdrop --lines 200 --nostream` |
| CPU and memory | `pm2 monit` |
| Restart | `pm2 restart peerdrop` (graceful; don't use `restart all` on a shared server) |
| Stop | `pm2 stop peerdrop` |
| Health | `curl -s http://127.0.0.1:3750/healthz` |
| Remove the site | `sudo rm /etc/nginx/sites-enabled/peerdrop.example.com && sudo nginx -t && sudo systemctl reload nginx` |

## What uses your server's resources

- **Idle and signaling:** about 100–150 MB of memory for the process, plus roughly 36 KB per
  connected user. CPU is near zero.
- **Direct transfers:** nothing; file data goes browser to browser.
- **Relayed transfers:** every byte passes through the server (in and out), about 18% of one CPU
  core per transfer at the default 25 MB/s cap. Lower `RELAY_MBPS` if bandwidth is shared with
  your other projects.
