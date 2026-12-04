// Socket.IO room hub: room lifecycle, WebRTC signaling and the encrypted relay fallback.
// Live membership is in memory (authoritative for routing); RoomStore persists metadata.
import crypto from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import {
  RELAY_MAX_BYTES,
  ROOM_CODE_RE,
  type Ack,

  type ClientToServerEvents,
  type ServerToClientEvents,
  type SignalData,
  type SocketData,
} from '../../shared/events';
import { newRoomRecord, type RoomPatch, type Counter, type RoomStore } from './store';

type IO = Server<ClientToServerEvents, ServerToClientEvents, object, SocketData>;
type Sock = Socket<ClientToServerEvents, ServerToClientEvents, object, SocketData>;

interface LiveRoom {
  code: string;
  seederId: string;
  ownerHash: string;
  guests: Set<string>;
  fileCount: number;
  totalBytes: number;
  manifestCipher: string | null;
  createdAt: number;
}

export interface RoomHubOptions {
  store: RoomStore;
  maxGuests: number;
  iceServers: () => RTCIceServer[];
  /** Per-socket relay byte budget; sockets that exceed it are disconnected. Omit for no limit (tests). */
  relayBudget?: () => { take(bytes: number): boolean };
  relayMBps?: number;
}

const ROOM_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no i/l/o/0/1
const SIGNAL_KINDS = new Set(['offer', 'answer', 'ice', 'relay', 'want-relay']);
const MAX_SIGNAL_SDP = 64 * 1024;
const MAX_MANIFEST_CIPHER = 512 * 1024;

export function generateRoomCode(len = 7): string {
  let s = '';
  for (let i = 0; i < len; i++) s += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
  return s;
}
export const hashOwnerToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Small token bucket for per-socket rate limiting. */
class Bucket {
  private tokens: number;
  private last = Date.now();
  constructor(private capacity: number, private perSecond: number) {
    this.tokens = capacity;
  }
  take(n = 1) {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const fail = (message: string) => ({ success: false as const, message });
const replyFn = <T extends object>(ack: unknown): Ack<T> =>
  typeof ack === 'function' ? (ack as Ack<T>) : () => {};

function validSignal(data: unknown): data is SignalData {
  if (!isObj(data) || typeof data.kind !== 'string' || !SIGNAL_KINDS.has(data.kind)) return false;
  if (data.kind === 'offer' || data.kind === 'answer') {
    const sdp = data.sdp;
    return isObj(sdp) && typeof sdp.sdp === 'string' && sdp.sdp.length <= MAX_SIGNAL_SDP && typeof sdp.type === 'string';
  }
  if (data.kind === 'ice') return isObj(data.candidate) && JSON.stringify(data.candidate).length <= 4096;
  return true;
}

export class RoomHub {
  readonly live = new Map<string, LiveRoom>();

  constructor(private io: IO, private opts: RoomHubOptions) {}

  isLive = (code: string) => this.live.has(code);

  private persist(code: string, patch: RoomPatch, inc?: Partial<Record<Counter, number>>) {
    this.opts.store.update(code, patch, inc).catch((err) => console.error(`[store] update ${code}:`, err.message));
  }

  /** The id `socket` may address in its room (seeder <-> guests only), or null. */
  private counterpart(socket: Sock, targetId: unknown): string | null {
    if (typeof targetId !== 'string') return null;
    const room = socket.data.roomCode ? this.live.get(socket.data.roomCode) : undefined;
    if (!room) return null;
    if (socket.data.role === 'seeder') return room.guests.has(targetId) ? targetId : null;
    return targetId === room.seederId ? targetId : null;
  }

  private resetSocket(id: string) {
    const s = this.io.sockets.sockets.get(id);
    if (s) s.data = { roomCode: null, role: null };
  }

  private leave(socket: Sock) {
    const code = socket.data.roomCode;
    const room = code ? this.live.get(code) : undefined;
    socket.data = { roomCode: null, role: null };
    if (!room || !code) return;
    if (room.seederId === socket.id) {
      for (const g of room.guests) {
        this.io.to(g).emit('roomClosed', { reason: 'seeder-left' });
        this.resetSocket(g);
      }
      this.live.delete(code);
      // Room is over: drop even the ciphertext manifest.
      this.persist(code, { status: 'closed', closedAt: Date.now(), peerCount: 0, manifestCipher: null });
    } else if (room.guests.delete(socket.id)) {
      this.io.to(room.seederId).emit('peerLeft', { peerId: socket.id });
      this.persist(code, { peerCount: room.guests.size, status: room.guests.size ? 'active' : 'waiting' });
    }
  }

  attach(socket: Sock) {
    socket.data = { roomCode: null, role: null };
    const limits = { room: new Bucket(10, 0.2), signal: new Bucket(400, 50), meta: new Bucket(30, 1) };
    const relayBudget = this.opts.relayBudget?.();

    socket.on('getConfig', (ack) => {
      replyFn<{ config: object }>(ack)({
        success: true,
        config: { iceServers: this.opts.iceServers(), maxGuests: this.opts.maxGuests, storage: this.opts.store.kind, relayMBps: this.opts.relayMBps ?? 0 },
      });
    });

    socket.on('createRoom', async (input, ack) => {
      const reply = replyFn<{ roomCode: string; peerId: string }>(ack);
      if (!limits.room.take()) return reply(fail('Too many requests, slow down.'));
      if (socket.data.roomCode) return reply(fail('Already in a room.'));
      const token = isObj(input) ? input.ownerToken : undefined;
      if (typeof token !== 'string' || token.length < 16 || token.length > 128) return reply(fail('Invalid owner token.'));
      const ownerHash = hashOwnerToken(token);

      for (let attempt = 0; attempt < 6; attempt++) {
        const code = generateRoomCode();
        if (this.live.has(code)) continue;
        let created = true;
        try {
          created = await this.opts.store.create(newRoomRecord(code, ownerHash));
        } catch (err) {
          // Metadata is best effort: a DB outage must not block live transfers.
          console.error('[store] create failed, continuing without persistence:', (err as Error).message);
        }
        if (!created || this.live.has(code)) continue;
        if (!socket.connected) return;
        this.live.set(code, {
          code,
          seederId: socket.id,
          ownerHash,
          guests: new Set(),
          fileCount: 0,
          totalBytes: 0,
          manifestCipher: null,
          createdAt: Date.now(),
        });
        socket.data = { roomCode: code, role: 'seeder' };
        return reply({ success: true, roomCode: code, peerId: socket.id });
      }
      reply(fail('Could not allocate a room code, please retry.'));
    });

    socket.on('joinRoom', (input, ack) => {
      const reply = replyFn<{ roomCode: string; peerId: string; seederId: string }>(ack);
      if (!limits.room.take()) return reply(fail('Too many requests, slow down.'));
      const code = isObj(input) && typeof input.roomCode === 'string' ? input.roomCode.trim().toLowerCase() : '';
      if (!ROOM_CODE_RE.test(code)) return reply(fail('Invalid room code.'));
      if (socket.data.roomCode) return reply(fail('Already in a room.'));
      const room = this.live.get(code);
      if (!room) return reply(fail('Room not found, or the sender is offline.'));
      if (room.seederId === socket.id) return reply(fail('Cannot join your own room.'));
      if (room.guests.size >= this.opts.maxGuests) return reply(fail('Room is full.'));

      room.guests.add(socket.id);
      socket.data = { roomCode: code, role: 'guest' };
      this.io.to(room.seederId).emit('peerJoined', { peerId: socket.id, seederId: room.seederId });
      this.persist(code, { status: 'active', peerCount: room.guests.size }, { peersServed: 1 });
      reply({ success: true, roomCode: code, peerId: socket.id, seederId: room.seederId });
    });

    socket.on('peekRoom', (input, ack) => {
      const reply = replyFn<{ room: object }>(ack);
      if (!limits.room.take(0.25)) return reply(fail('Too many requests, slow down.'));
      const code = isObj(input) && typeof input.roomCode === 'string' ? input.roomCode.trim().toLowerCase() : '';
      const room = ROOM_CODE_RE.test(code) ? this.live.get(code) : undefined;
      if (!room) return reply(fail('Room not found, or the sender is offline.'));
      reply({
        success: true,
        room: {
          roomCode: room.code,
          status: room.guests.size ? 'active' : 'waiting',
          peerCount: room.guests.size,
          fileCount: room.fileCount,
          totalBytes: room.totalBytes,
          manifestCipher: room.manifestCipher,
          createdAt: room.createdAt,
        },
      });
    });

    socket.on('signal', (input, ack) => {
      const reply = replyFn(ack);
      if (!limits.signal.take()) return reply(fail('Rate limited.'));
      if (!isObj(input) || !validSignal(input.data)) return reply(fail('Invalid signal.'));
      const target = this.counterpart(socket, input.targetId);
      if (!target) return reply(fail('Target is not a peer in your room.'));
      this.io.to(target).emit('signal', { senderId: socket.id, data: input.data });
      reply({ success: true });
    });

    socket.on('relay', (targetId, payload: unknown) => {
      // Ciphertext only: the server cannot decrypt it (key is in the link's #fragment).
      // Socket.IO delivers browser ArrayBuffers to Node as Buffer.
      if (!Buffer.isBuffer(payload) || payload.length === 0 || payload.length > RELAY_MAX_BYTES) return;
      if (relayBudget && !relayBudget.take(payload.length)) {
        // Dropping a frame would corrupt the stream anyway; cut the abusive socket instead.
        console.warn(`[access] relay budget exceeded by ${socket.id}; disconnecting`);
        socket.disconnect(true);
        return;
      }
      const target = this.counterpart(socket, targetId);
      if (target) this.io.to(target).emit('relay', socket.id, payload as unknown as ArrayBuffer);
    });

    socket.on('kickPeer', (input, ack) => {
      const reply = replyFn(ack);
      if (socket.data.role !== 'seeder') return reply(fail('Only the sender can remove peers.'));
      const target = this.counterpart(socket, isObj(input) ? input.peerId : undefined);
      const room = this.live.get(socket.data.roomCode!);
      if (!target || !room) return reply(fail('Peer not in room.'));
      room.guests.delete(target);
      this.io.to(target).emit('roomClosed', { reason: 'kicked' });
      this.resetSocket(target);
      this.persist(room.code, { peerCount: room.guests.size, status: room.guests.size ? 'active' : 'waiting' });
      reply({ success: true });
    });

    socket.on('updateRoomMeta', (input, ack) => {
      const reply = replyFn(ack);
      if (!limits.meta.take()) return reply(fail('Rate limited.'));
      if (socket.data.role !== 'seeder') return reply(fail('Only the sender can update metadata.'));
      const room = this.live.get(socket.data.roomCode!);
      if (!room || !isObj(input)) return reply(fail('Invalid input.'));
      const { fileCount, totalBytes, manifestCipher } = input;
      if (!isInt(fileCount, 0, 1_000_000) || !isInt(totalBytes, 0, Number.MAX_SAFE_INTEGER)) {
        return reply(fail('Invalid file count or size.'));
      }
      const cipher =
        typeof manifestCipher === 'string' && manifestCipher.length <= MAX_MANIFEST_CIPHER && /^[A-Za-z0-9_-]*$/.test(manifestCipher)
          ? manifestCipher
          : null;
      Object.assign(room, { fileCount, totalBytes, manifestCipher: cipher });
      this.persist(room.code, { fileCount, totalBytes, manifestCipher: cipher });
      reply({ success: true });
    });

    socket.on('reportTransfer', (input, ack) => {
      const reply = replyFn(ack);
      if (!limits.meta.take()) return reply(fail('Rate limited.'));
      if (socket.data.role !== 'guest') return reply(fail('Only receivers report transfers.'));
      const room = this.live.get(socket.data.roomCode!);
      if (!room || !isObj(input)) return reply(fail('Invalid input.'));
      const { bytes, files, mode, durationMs } = input;
      if (!isInt(bytes, 0, Number.MAX_SAFE_INTEGER) || !isInt(files, 0, 1_000_000) || !isInt(durationMs, 0, 1e10)) {
        return reply(fail('Invalid report.'));
      }
      if (mode !== 'direct' && mode !== 'relay') return reply(fail('Invalid mode.'));
      const capped = room.totalBytes ? Math.min(bytes, room.totalBytes) : bytes;
      this.persist(room.code, {}, { bytesTransferred: capped, completedTransfers: 1, relayTransfers: mode === 'relay' ? 1 : 0 });
      reply({ success: true });
    });

    socket.on('getHistory', async (input, ack) => {
      const reply = replyFn<{ rooms: object[] }>(ack);
      if (!limits.room.take(0.5)) return reply(fail('Too many requests, slow down.'));
      const token = isObj(input) ? input.ownerToken : undefined;
      if (typeof token !== 'string' || token.length < 16 || token.length > 128) return reply(fail('Invalid owner token.'));
      try {
        const rows = await this.opts.store.listByOwner(hashOwnerToken(token), 20);
        reply({
          success: true,
          rooms: rows.map(({ ownerHash: _o, manifestCipher: _m, peerCount: _p, updatedAt: _u, ...h }) => h),
        });
      } catch (err) {
        console.error('[store] history:', (err as Error).message);
        reply(fail('History is unavailable right now.'));
      }
    });

    socket.on('leaveRoom', (ack) => {
      this.leave(socket);
      replyFn(ack)({ success: true });
    });

    socket.on('disconnect', () => this.leave(socket));
  }
}
