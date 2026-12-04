// Integration tests for the Socket.IO room hub (no Next, in-memory store).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents, SocketData, AckResult, PublicRoomInfo } from '../shared/events';
import { RoomHub } from '../server/rooms/handlers';
import { MemoryRoomStore } from '../server/rooms/store';

type C = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let srv: http.Server;
let ioServer: Server;
const store = new MemoryRoomStore();
const clients: C[] = [];
const OWNER = 'owner-token-0123456789abcdef';

before(async () => {
  srv = http.createServer();
  ioServer = new Server<ClientToServerEvents, ServerToClientEvents, object, SocketData>(srv, { transports: ['websocket'] });
  const hub = new RoomHub(ioServer as never, { store, maxGuests: 2, iceServers: () => [] });
  ioServer.on('connection', (s) => hub.attach(s as never));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => {
  clients.forEach((c) => c.close());
  await new Promise<void>((r) => ioServer.close(() => r()));
});

async function client(): Promise<C> {
  const c: C = connect(url, { transports: ['websocket'], forceNew: true });
  clients.push(c);
  await new Promise<void>((r) => c.on('connect', () => r()));
  return c;
}
const call = <T extends object>(fn: (ack: (r: AckResult<T>) => void) => void) => new Promise<AckResult<T>>((r) => fn(r));
const next = <K extends keyof ServerToClientEvents>(c: C, ev: K) =>
  new Promise<Parameters<ServerToClientEvents[K]>>((r) => c.once(ev, ((...a: never[]) => r(a as never)) as never));
const quiet = (c: C, ev: keyof ServerToClientEvents, ms = 150) =>
  new Promise<boolean>((r) => {
    const t = setTimeout(() => (c.off(ev), r(true)), ms);
    c.once(ev, (() => (clearTimeout(t), r(false))) as never);
  });

async function room() {
  const seeder = await client();
  const created = await call<{ roomCode: string; peerId: string }>((a) => seeder.emit('createRoom', { ownerToken: OWNER }, a));
  assert.ok(created.success);
  return { seeder, code: created.roomCode, seederId: created.peerId };
}

test('create → join → signal → relay round trip', async () => {
  const { seeder, code, seederId } = await room();
  assert.match(code, /^[a-hj-km-np-z2-9]{7}$/);
  const guest = await client();
  const joinedEv = next(seeder, 'peerJoined');
  const joined = await call<{ seederId: string; peerId: string }>((a) => guest.emit('joinRoom', { roomCode: code.toUpperCase() }, a));
  assert.ok(joined.success && joined.seederId === seederId);
  const [{ peerId }] = await joinedEv;
  assert.equal(peerId, joined.peerId);

  const sig = next(guest, 'signal');
  seeder.emit('signal', { targetId: peerId, data: { kind: 'relay' } });
  assert.deepEqual((await sig)[0], { senderId: seederId, data: { kind: 'relay' } });

  const rel = next(guest, 'relay');
  seeder.emit('relay', peerId, new Uint8Array([1, 2, 3, 4]).buffer);
  const [from, payload] = await rel;
  assert.equal(from, seederId);
  assert.deepEqual(new Uint8Array(payload as ArrayBuffer), new Uint8Array([1, 2, 3, 4]));

  const rec = await store.get(code);
  assert.equal(rec?.status, 'active');
  assert.equal(rec?.peersServed, 1);
});

test('isolation: outsiders and other guests cannot be signaled or relayed to', async () => {
  const { seeder, code } = await room();
  const g1 = await client();
  const g2 = await client();
  const outsider = await client();
  const j1 = await call<{ peerId: string }>((a) => g1.emit('joinRoom', { roomCode: code }, a));
  await call((a) => g2.emit('joinRoom', { roomCode: code }, a));
  assert.ok(j1.success);

  const bad = await call((a) => g2.emit('signal', { targetId: j1.peerId, data: { kind: 'relay' } }, a));
  assert.equal(bad.success, false);
  const bad2 = await call((a) => outsider.emit('signal', { targetId: j1.peerId, data: { kind: 'relay' } }, a));
  assert.equal(bad2.success, false);
  const silent = quiet(g1, 'relay');
  g2.emit('relay', j1.peerId, new Uint8Array([9]).buffer);
  outsider.emit('relay', j1.peerId, new Uint8Array([9]).buffer);
  assert.ok(await silent, 'guest received a relay frame it should not have');

  const invalid = await call((a) => seeder.emit('signal', { targetId: j1.peerId, data: { kind: 'evil' } as never }, a));
  assert.equal(invalid.success, false);
});

test('room is full at maxGuests; kicked guests are told', async () => {
  const { seeder, code } = await room();
  const g1 = await client();
  const g2 = await client();
  const g3 = await client();
  const j1 = await call<{ peerId: string }>((a) => g1.emit('joinRoom', { roomCode: code }, a));
  await call((a) => g2.emit('joinRoom', { roomCode: code }, a));
  const full = await call((a) => g3.emit('joinRoom', { roomCode: code }, a));
  assert.equal(full.success, false);

  const closed = next(g1, 'roomClosed');
  const k = await call((a) => seeder.emit('kickPeer', { peerId: j1.success ? j1.peerId : '' }, a));
  assert.ok(k.success);
  assert.equal((await closed)[0].reason, 'kicked');
  const nowFits = await call((a) => g3.emit('joinRoom', { roomCode: code }, a));
  assert.ok(nowFits.success);
});

test('seeder leaving closes the room, notifies guests and keeps history', async () => {
  const { seeder, code } = await room();
  const guest = await client();
  await call((a) => guest.emit('joinRoom', { roomCode: code }, a));
  await call((a) => seeder.emit('updateRoomMeta', { fileCount: 3, totalBytes: 1000, manifestCipher: 'abc_-' }, a));
  const peek = await call<{ room: PublicRoomInfo }>((a) => guest.emit('peekRoom', { roomCode: code }, a));
  assert.ok(peek.success && peek.room.fileCount === 3 && peek.room.manifestCipher === 'abc_-');

  await call((a) => guest.emit('reportTransfer', { bytes: 5000, files: 3, mode: 'relay', durationMs: 10 }, a));
  const closed = next(guest, 'roomClosed');
  seeder.disconnect();
  assert.equal((await closed)[0].reason, 'seeder-left');
  const late = await client();
  const again = await call((a) => late.emit('joinRoom', { roomCode: code }, a));
  assert.equal(again.success, false);

  const rec = await store.get(code);
  assert.equal(rec?.status, 'closed');
  assert.equal(rec?.manifestCipher, null, 'ciphertext manifest should be dropped on close');
  assert.equal(rec?.bytesTransferred, 1000, 'reported bytes are capped at room size');
  assert.equal(rec?.relayTransfers, 1);

  const owner = await client();
  const hist = await call<{ rooms: { roomCode: string }[] }>((a) => owner.emit('getHistory', { ownerToken: OWNER }, a));
  assert.ok(hist.success && hist.rooms.some((r) => r.roomCode === code));
  const notMine = await call<{ rooms: unknown[] }>((a) => owner.emit('getHistory', { ownerToken: 'someone-else-token-xyz' }, a));
  assert.ok(notMine.success && notMine.rooms.length === 0);
});

test('input validation', async () => {
  const c = await client();
  assert.equal((await call((a) => c.emit('createRoom', { ownerToken: 'short' }, a))).success, false);
  assert.equal((await call((a) => c.emit('joinRoom', { roomCode: '../../x' }, a))).success, false);
  assert.equal((await call((a) => c.emit('joinRoom', { roomCode: 'aaaaaaa' }, a))).success, false);
  assert.equal((await call((a) => c.emit('updateRoomMeta', { fileCount: 1, totalBytes: 1, manifestCipher: null }, a))).success, false);
  assert.equal((await call((a) => c.emit('kickPeer', { peerId: 'x' }, a))).success, false);
});
