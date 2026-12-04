// Persistence for room metadata. Live routing (who is connected where) stays in memory in
// handlers.ts; this store keeps what is useful after the fact: status, sizes, transfer stats and
// per-owner history. File names never reach it: the manifest is stored only as client-side ciphertext.
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { HistoryEntry, RoomStatus } from '../../shared/events';

export interface RoomRecord extends HistoryEntry {
  ownerHash: string;
  peerCount: number;
  manifestCipher: string | null;
  updatedAt: number;
}

export type Counter = 'peersServed' | 'bytesTransferred' | 'completedTransfers' | 'relayTransfers';
export type RoomPatch = Partial<Pick<RoomRecord, 'status' | 'peerCount' | 'fileCount' | 'totalBytes' | 'manifestCipher' | 'closedAt'>>;

export interface RoomStore {
  readonly kind: 'firestore' | 'memory';
  /** Returns false if the code is already taken (also by a historical room). */
  create(record: RoomRecord): Promise<boolean>;
  update(code: string, patch: RoomPatch, increments?: Partial<Record<Counter, number>>): Promise<void>;
  get(code: string): Promise<RoomRecord | null>;
  listByOwner(ownerHash: string, limit: number): Promise<RoomRecord[]>;
  /** Marks rooms still 'waiting'/'active' but not live (e.g. after a crash) as expired. */
  expireOrphans(isLive: (code: string) => boolean, idleMs: number): Promise<number>;
}

const HISTORY_RETENTION_MS = 30 * 24 * 3600 * 1000;

export function newRoomRecord(roomCode: string, ownerHash: string, now = Date.now()): RoomRecord {
  return {
    roomCode,
    ownerHash,
    status: 'waiting',
    peerCount: 0,
    peersServed: 0,
    fileCount: 0,
    totalBytes: 0,
    manifestCipher: null,
    bytesTransferred: 0,
    completedTransfers: 0,
    relayTransfers: 0,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
  };
}

// ------------------------------------------------------------------ memory
export class MemoryRoomStore implements RoomStore {
  readonly kind = 'memory' as const;
  private rooms = new Map<string, RoomRecord>();
  /** Bounded so a busy server without Firestore can't grow history without limit. */
  constructor(private maxRecords = 10_000) {}

  async create(record: RoomRecord) {
    if (this.rooms.has(record.roomCode)) return false;
    this.rooms.set(record.roomCode, { ...record });
    // Map keeps insertion order: evict the oldest records first.
    for (const code of this.rooms.keys()) {
      if (this.rooms.size <= this.maxRecords) break;
      this.rooms.delete(code);
    }
    return true;
  }
  async update(code: string, patch: RoomPatch, inc: Partial<Record<Counter, number>> = {}) {
    const r = this.rooms.get(code);
    if (!r) return;
    Object.assign(r, patch, { updatedAt: Date.now() });
    for (const [k, v] of Object.entries(inc) as [Counter, number][]) r[k] += v;
  }
  async get(code: string) {
    const r = this.rooms.get(code);
    return r ? { ...r } : null;
  }
  async listByOwner(ownerHash: string, limit: number) {
    return [...this.rooms.values()]
      .filter((r) => r.ownerHash === ownerHash)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async expireOrphans(isLive: (code: string) => boolean, idleMs: number) {
    let n = 0;
    const cutoff = Date.now() - idleMs;
    for (const r of this.rooms.values()) {
      if ((r.status === 'waiting' || r.status === 'active') && !isLive(r.roomCode) && r.updatedAt < cutoff) {
        r.status = 'expired';
        r.closedAt = Date.now();
        r.manifestCipher = null;
        n++;
      }
    }
    // Memory store: drop history past the retention window.
    for (const [code, r] of this.rooms) if (r.createdAt < Date.now() - HISTORY_RETENTION_MS) this.rooms.delete(code);
    return n;
  }
}

// ------------------------------------------------------------------ firestore
type Doc = Omit<RoomRecord, 'createdAt' | 'updatedAt' | 'closedAt'> & {
  createdAt: Timestamp;
  updatedAt: Timestamp;
  closedAt: Timestamp | null;
  /** Configure a Firestore TTL policy on this field to auto-delete old history. */
  purgeAt: Timestamp;
};

const toMs = (t: Timestamp | null | undefined) => (t ? t.toMillis() : null);

function fromDoc(d: Doc): RoomRecord {
  return {
    roomCode: d.roomCode,
    ownerHash: d.ownerHash,
    status: d.status,
    peerCount: d.peerCount ?? 0,
    peersServed: d.peersServed ?? 0,
    fileCount: d.fileCount ?? 0,
    totalBytes: d.totalBytes ?? 0,
    manifestCipher: d.manifestCipher ?? null,
    bytesTransferred: d.bytesTransferred ?? 0,
    completedTransfers: d.completedTransfers ?? 0,
    relayTransfers: d.relayTransfers ?? 0,
    createdAt: toMs(d.createdAt) ?? 0,
    updatedAt: toMs(d.updatedAt) ?? 0,
    closedAt: toMs(d.closedAt),
  };
}

export class FirestoreRoomStore implements RoomStore {
  readonly kind = 'firestore' as const;
  private col;
  constructor(db: Firestore, collection = 'rooms') {
    this.col = db.collection(collection);
  }

  async create(record: RoomRecord) {
    const doc: Doc = {
      ...record,
      createdAt: Timestamp.fromMillis(record.createdAt),
      updatedAt: Timestamp.fromMillis(record.updatedAt),
      closedAt: null,
      purgeAt: Timestamp.fromMillis(record.createdAt + HISTORY_RETENTION_MS),
    };
    try {
      await this.col.doc(record.roomCode).create(doc); // fails with ALREADY_EXISTS on collision
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 6) return false; // gRPC ALREADY_EXISTS
      throw err;
    }
  }

  async update(code: string, patch: RoomPatch, inc: Partial<Record<Counter, number>> = {}) {
    const data: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
    for (const [k, v] of Object.entries(patch)) {
      data[k] = k === 'closedAt' && typeof v === 'number' ? Timestamp.fromMillis(v) : v;
    }
    for (const [k, v] of Object.entries(inc)) if (v) data[k] = FieldValue.increment(v);
    await this.col.doc(code).update(data);
  }

  async get(code: string) {
    const snap = await this.col.doc(code).get();
    return snap.exists ? fromDoc(snap.data() as Doc) : null;
  }

  async listByOwner(ownerHash: string, limit: number) {
    // Single-field equality query: works without a composite index. Sorted in memory.
    const snap = await this.col.where('ownerHash', '==', ownerHash).limit(100).get();
    return snap.docs
      .map((d) => fromDoc(d.data() as Doc))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  async expireOrphans(isLive: (code: string) => boolean, idleMs: number) {
    const open: RoomStatus[] = ['waiting', 'active'];
    const snap = await this.col.where('status', 'in', open).limit(300).get();
    const cutoff = Date.now() - idleMs;
    const batch = this.col.firestore.batch();
    let n = 0;
    for (const d of snap.docs) {
      const r = fromDoc(d.data() as Doc);
      if (isLive(r.roomCode) || r.updatedAt >= cutoff) continue;
      batch.update(d.ref, {
        status: 'expired',
        closedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        manifestCipher: null,
      });
      n++;
    }
    if (n) await batch.commit();
    return n;
  }
}
