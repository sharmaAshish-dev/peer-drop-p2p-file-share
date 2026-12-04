// PM2 process file for PeerDrop. Usage: pm2 start ecosystem.config.cjs && pm2 save
// Full guide: docs/DEPLOY.md
//
// PORT and HOST come from .env (one place, shared with scripts/deploy.sh and
// scripts/setup-nginx.sh). The default port is deliberately not 3000, which other Node apps on a
// shared server usually take. Keep secrets (Firebase, TURN) in .env too, never in this file.
const fs = require('node:fs');
const path = require('node:path');

function readDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const dotenv = readDotEnv(path.join(__dirname, '.env'));
const PORT = Number(dotenv.PORT) || 3750;
// Loopback only: the public entry point is the nginx reverse proxy.
const HOST = dotenv.HOST || '127.0.0.1';

module.exports = {
  apps: [
    {
      name: 'peerdrop',
      cwd: __dirname, // .env is read from here
      script: 'server/index.ts',
      // Run TypeScript in-process (no wrapper), so PM2's SIGTERM reaches the server and its
      // graceful shutdown can tell connected clients before exiting.
      interpreter: 'node',
      interpreter_args: '--import tsx',

      // Exactly ONE instance. Live rooms are held in memory; cluster mode or instances > 1 would
      // put a sender and its receivers in different processes and break signaling.
      exec_mode: 'fork',
      instances: 1,

      autorestart: true,
      min_uptime: '10s',
      max_restarts: 10,
      exp_backoff_restart_delay: 200,
      kill_timeout: 8000, // > the server's 5 s graceful-shutdown window
      max_memory_restart: '768M', // a restart ends live sessions, so keep this generous
      time: true, // timestamp log lines

      env: { NODE_ENV: 'production', PORT, HOST },
    },
  ],
};
