// Abuse controls: origin allow-list, client IP, per-IP cap, relay byte budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { ByteBudget, ConnectionLimiter, clientIp, isOriginAllowed, parseOrigins } from '../server/access';
import { RoomHub } from '../server/rooms/handlers';
import { MemoryRoomStore } from '../server/rooms/store';

test('origin check: same-origin by default, explicit allow-list when configured', () => {
  assert.equal(isOriginAllowed('https://peerdrop.app', 'peerdrop.app', []), true);
  assert.equal(isOriginAllowed('https://evil.example', 'peerdrop.app', []), false);
  assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:3000', []), true);
  assert.equal(isOriginAllowed('http://localhost:3001', 'localhost:3000', []), false, 'port matters');
  assert.equal(isOriginAllowed('null', 'peerdrop.app', []), false, 'opaque origins rejected');
  assert.equal(isOriginAllowed(undefined, 'peerdrop.app', []), true, 'non-browser clients fall to rate limits');
  const allowed = parseOrigins(' https://a.example , not a url, https://b.example/path ');
  assert.deepEqual(allowed, ['https://a.example', 'https://b.example']);
  assert.equal(isOriginAllowed('https://b.example', 'whatever', allowed), true);
  assert.equal(isOriginAllowed('https://peerdrop.app', 'peerdrop.app', allowed), false, 'allow-list replaces same-origin');
});

test('clientIp only trusts X-Forwarded-For behind a proxy', () => {
  const req = { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.1' } } as never;
  assert.equal(clientIp(req, false), '10.0.0.1');
  assert.equal(clientIp(req, true), '203.0.113.9');
});

test('ConnectionLimiter caps per IP and releases', () => {
  const l = new ConnectionLimiter(2);
  assert.ok(l.tryAcquire('a') && l.tryAcquire('a'));
  assert.equal(l.tryAcquire('a'), false);
  assert.ok(l.tryAcquire('b'));
  l.release('a');
  assert.ok(l.tryAcquire('a'));
  l.release('a');
  l.release('a');
  l.release('b');
  assert.equal(l.size, 0);
});

test('ByteBudget allows a burst then refuses until refilled', () => {
  const b = new ByteBudget(1000, 0);
  assert.ok(b.take(600));
  assert.ok(b.take(400));
  assert.equal(b.take(1), false);
});

test('relay: a socket that exceeds its byte budget is disconnected', async () => {
  const srv = http.createServer();
  const io = new Server(srv, { transports: ['websocket'] });
  const hub = new RoomHub(io as never, {
    store: new MemoryRoomStore(),
    maxGuests: 4,
    iceServers: () => [],
    relayBudget: () => new ByteBudget(100_000, 0),
  });
  io.on('connection', (s) => hub.attach(s as never));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const mk = async () => {
    const c = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise<void>((r) => c.on('connect', () => r()));
    return c;
  };
  try {
    const seeder = await mk();
    const created = await new Promise<{ success: boolean; roomCode?: string }>((r) => seeder.emit('createRoom', { ownerToken: 'owner-token-abcdefghijklmnop' }, r));
    const guest = await mk();
    const joined = await new Promise<{ success: boolean; peerId?: string }>((r) => guest.emit('joinRoom', { roomCode: created.roomCode }, r));
    assert.ok(joined.success);
    let received = 0;
    guest.on('relay', () => received++);
    const dropped = new Promise<string>((r) => seeder.on('disconnect', (reason) => r(reason)));
    const frame = new Uint8Array(40_000).buffer;
    for (let i = 0; i < 4; i++) seeder.emit('relay', joined.peerId, frame); // 160 KB > 100 KB budget
    assert.equal(await dropped, 'io server disconnect');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(received, 2, 'frames within budget were relayed, the rest were not');
    guest.close();
  } finally {
    await new Promise<void>((r) => io.close(() => r()));
  }
});
