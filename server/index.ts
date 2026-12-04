// PeerDrop: one Node process serves the Next.js app, Socket.IO signaling and the encrypted relay.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import next from 'next';
import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from '../shared/events';
import { RELAY_MAX_BYTES } from '../shared/events';
import { initFirestore } from './firebase';
import { FirestoreRoomStore, MemoryRoomStore, type RoomStore } from './rooms/store';
import { RoomHub } from './rooms/handlers';
import { ByteBudget, ConnectionLimiter, clientIp, isOriginAllowed, parseOrigins } from './access';

try {
  process.loadEnvFile();
} catch {
  /* no .env: fine */
}

const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const maxGuests = Math.min(Number(process.env.MAX_GUESTS) || 64, 256);
const allowedOrigins = parseOrigins(process.env.ALLOWED_ORIGINS);
const trustProxy = process.env.TRUST_PROXY === '1';
const maxConnPerIp = Number(process.env.MAX_CONN_PER_IP) || 20;
// Relay is the expensive path (server bandwidth): budget per socket, burst + sustained MB/s.
const relayMBps = Number(process.env.RELAY_MBPS) || 25;

function iceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()),
      username: process.env.TURN_USER || '',
      credential: process.env.TURN_PASS || '',
    });
  }
  return servers;
}

function createStore(): RoomStore {
  try {
    const db = initFirestore();
    if (db) {
      console.log('[store] Firestore enabled');
      return new FirestoreRoomStore(db);
    }
  } catch (err) {
    console.error('[store] Firestore init failed, using memory store:', (err as Error).message);
  }
  console.log('[store] No Firebase credentials: room metadata kept in memory');
  return new MemoryRoomStore();
}

async function main() {
  // Optional HTTPS: WebRTC + WebCrypto need a secure context when not on localhost (e.g. phones on LAN).
  const tls =
    process.env.TLS_CERT && process.env.TLS_KEY
      ? { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }
      : null;
  const server = tls ? https.createServer(tls) : http.createServer();

  const app = next({ dev, hostname: 'localhost', port, httpServer: server } as Parameters<typeof next>[0]);
  const handle = app.getRequestHandler();
  await app.prepare();
  const nextUpgrade = app.getUpgradeHandler();

  const io = new Server<ClientToServerEvents, ServerToClientEvents, object, SocketData>(server, {
    transports: ['websocket'],
    maxHttpBufferSize: RELAY_MAX_BYTES + 4096,
    destroyUpgrade: false, // leave other upgrades (Next HMR) alone
    serveClient: false,
    allowRequest: (req, cb) => {
      const ok = isOriginAllowed(req.headers.origin, req.headers.host, allowedOrigins);
      if (!ok) console.warn(`[access] rejected socket from origin ${String(req.headers.origin).slice(0, 100)}`);
      cb(ok ? null : 'origin not allowed', ok);
    },
  });
  const store = createStore();
  const hub = new RoomHub(io, {
    store,
    maxGuests,
    iceServers,
    relayBudget: () => new ByteBudget(relayMBps * 2e6, relayMBps * 1e6),
    relayMBps,
  });
  const perIp = new ConnectionLimiter(maxConnPerIp);
  io.on('connection', (socket) => {
    const ip = clientIp(socket.request, trustProxy);
    if (!perIp.tryAcquire(ip)) {
      socket.disconnect(true);
      return;
    }
    socket.on('disconnect', () => perIp.release(ip));
    hub.attach(socket);
  });

  const startedAt = Date.now();
  server.on('request', (req, res) => {
    if (req.url?.startsWith('/socket.io/')) return; // engine.io answers these
    if (req.url === '/healthz') {
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ ok: true, store: store.kind, rooms: hub.live.size, sockets: io.engine.clientsCount, uptimeSec: Math.round((Date.now() - startedAt) / 1000) }));
      return;
    }
    handle(req, res);
  });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/socket.io/')) nextUpgrade(req, socket, head);
  });

  // Sweep rooms left 'waiting'/'active' by a crash or lost disconnect (port of the PeerDrop cron job).
  const sweep = setInterval(() => {
    store
      .expireOrphans(hub.isLive, 10 * 60 * 1000)
      .then((n) => n && console.log(`[store] expired ${n} orphaned room(s)`))
      .catch((err) => console.error('[store] sweep failed:', err.message));
  }, 5 * 60 * 1000);
  sweep.unref();

  // Graceful shutdown: tell clients, stop accepting, then exit (deploys/restarts end live sessions by design).
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${signal}: closing ${hub.live.size} live room(s)`);
    io.emit('roomClosed', { reason: 'server-restart' });
    io.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(port, host, () => {
    console.log(`PeerDrop ready on ${tls ? 'https' : 'http'}://localhost:${port} (${dev ? 'dev' : 'production'})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
