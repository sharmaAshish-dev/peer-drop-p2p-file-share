// Engine logic behind drag & drop: staging (dedupe) and drag-to-reorder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeldSink, PeerDropEngine, type PeerConn } from '../lib/engine';
import { ChunkHasher, type Control } from '../lib/protocol';
import type { StreamSink } from '../lib/stream-download';

const file = (name: string, size: number, lastModified: number) => new File([new Uint8Array(size)], name, { lastModified });
const names = (e: PeerDropEngine) => e.files.map((f) => `${f.meta.idx}:${f.meta.name}`);

test('addFiles skips exact duplicates (same path, size, mtime) and reports how many were added', () => {
  const e = new PeerDropEngine();
  const a = file('a.txt', 10, 1);
  assert.equal(e.addFiles([{ file: a, path: 'a.txt' }, { file: file('b.txt', 20, 2), path: 'b.txt' }]), 2);
  assert.equal(e.addFiles([{ file: a, path: 'a.txt' }]), 0, 'same file dropped again');
  assert.equal(e.addFiles([{ file: file('a.txt', 10, 1), path: 'a.txt' }]), 0, 'identical copy');
  assert.equal(e.addFiles([{ file: file('a.txt', 11, 1), path: 'a.txt' }]), 1, 'different size is a different file');
  assert.equal(e.addFiles([{ file: a, path: 'folder/a.txt' }]), 1, 'same file at another path is kept');
  assert.equal(e.addFiles([{ file: file('c.txt', 1, 3), path: 'c.txt' }, { file: file('c.txt', 1, 3), path: 'c.txt' }]), 1, 'dupes within one drop');
  assert.deepEqual(names(e), ['0:a.txt', '1:b.txt', '2:a.txt', '3:a.txt', '4:c.txt']);
});

test('setOrder / moveFile reorder and re-index; both are locked once a session is open', () => {
  const e = new PeerDropEngine();
  e.addFiles(['x', 'y', 'z'].map((n, i) => ({ file: file(`${n}.txt`, 1, i), path: `${n}.txt` })));
  e.moveFile(2, -1);
  assert.deepEqual(names(e), ['0:x.txt', '1:z.txt', '2:y.txt']);
  e.moveFile(0, -1); // out of range: no-op
  e.moveFile(2, 1);
  assert.deepEqual(names(e), ['0:x.txt', '1:z.txt', '2:y.txt']);
  e.setOrder([e.files[2]!, e.files[0]!, e.files[1]!]);
  assert.deepEqual(names(e), ['0:y.txt', '1:x.txt', '2:z.txt']);
  e.setOrder([e.files[0]!]); // wrong length: rejected
  assert.equal(e.files.length, 3);

  e.roomCode = 'abcdefg'; // indices are protocol identifiers once shared
  e.moveFile(0, 1);
  e.setOrder([e.files[1]!, e.files[0]!, e.files[2]!]);
  e.removeFile(0);
  assert.deepEqual(names(e), ['0:y.txt', '1:x.txt', '2:z.txt']);
});

test('HeldSink withholds the last chunk until finish', async () => {
  const log: string[] = [];
  const fake = { write: async (d: Uint8Array) => void log.push(`w${d[0]}`), finish: async (l: Uint8Array | null) => void log.push(`f${l?.[0] ?? '-'}`), abort: () => void log.push('a') };
  const h = new HeldSink(fake);
  await h.push(Uint8Array.of(1)); await h.push(Uint8Array.of(2)); await h.push(Uint8Array.of(3));
  assert.deepEqual(log, ['w1', 'w2']);
  await h.finish();
  assert.deepEqual(log, ['w1', 'w2', 'f3']);
});
test('HeldSink on an empty file finishes with nothing; abort never finishes', async () => {
  const log: string[] = [];
  const fake = { write: async () => void log.push('w'), finish: async (l: Uint8Array | null) => void log.push(`f${l ? 'x' : '-'}`), abort: () => void log.push('a') };
  await new HeldSink(fake).finish();
  const h = new HeldSink(fake); await h.push(Uint8Array.of(9)); h.abort();
  assert.deepEqual(log, ['f-', 'a']);
});
test('HeldSink.finish passes on the browser-side result', async () => {
  const fake = { write: async () => {}, finish: () => Promise.reject(new Error('download cancelled')), abort: () => {} };
  await assert.rejects(new HeldSink(fake).finish(), /download cancelled/);
});

// ---- engine download wiring: a guest mid-download with a fake peer and a stubbed stream sink
const DATA = [Uint8Array.of(1, 2), Uint8Array.of(3, 4)];
async function hashOf(chunks: Uint8Array[]) {
  const h = new ChunkHasher();
  for (const c of chunks) await h.add(c);
  return h.digest();
}
function guest(sink: Partial<StreamSink> | (() => Promise<StreamSink>)) {
  const e = new PeerDropEngine();
  e.role = 'guest';
  e.saveUrl = () => {};
  e.manifest = [{ idx: 0, name: 'a.bin', path: 'a.bin', size: 4, type: '', hash: null }];
  e.download = { idxs: [0], total: 4, done: 0, chunksWritten: 0, startedAt: 0, dir: null, stream: true, current: null };
  e.openStream = typeof sink === 'function' ? sink : async () => ({ write: async () => {}, finish: async () => {}, abort: () => {}, ...sink });
  const sent: Control[] = [];
  const p = { label: 'peer', send: (m: Control) => void sent.push(m) } as unknown as PeerConn;
  e.peers.set('x', p);
  const errs = () => e.logs.filter((l) => l.level === 'err').map((l) => l.text);
  const cancels = () => sent.filter((m) => m.type === 'cancel').length;
  return { e, p, sent, errs, cancels };
}
async function sendFile(g: ReturnType<typeof guest>, hash?: string) {
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  for (const [i, c] of DATA.entries()) await g.e.onChunk(g.p, 0, i, c);
  await g.e.onControl(g.p, { type: 'file-end', idx: 0, hash: hash ?? (await hashOf(DATA)), chunks: 2 });
}

test('a sink write failure cancels the transfer and stops the download', async () => {
  const g = guest({ write: async () => { throw new Error('download cancelled'); } });
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  await g.e.onChunk(g.p, 0, 0, DATA[0]!);
  await g.e.onChunk(g.p, 0, 1, DATA[1]!); // HeldSink writes the first chunk now
  assert.equal(g.cancels(), 1);
  assert.equal(g.e.download, null);
  assert.equal(g.e.fileState.get(0), 'failed');
});

test('frames still queued after an abort are dropped quietly', async () => {
  const g = guest({});
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  g.e.cancelAll();
  const before = g.cancels();
  await g.e.onChunk(g.p, 0, 0, DATA[0]!);
  await g.e.onChunk(g.p, 0, 1, DATA[1]!);
  await g.e.onControl(g.p, { type: 'file-end', idx: 0, hash: '00', chunks: 2 });
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  assert.equal(g.cancels(), before, 'no extra cancel frames');
  assert.deepEqual(g.errs(), [], 'no protocol-error log lines');
});

test('a real out-of-order chunk during a download is still a protocol error', async () => {
  const g = guest({});
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  await g.e.onChunk(g.p, 0, 1, DATA[1]!);
  assert.equal(g.e.download, null);
  assert.match(g.errs().join(), /out-of-order chunk/);
});

test('stopping while the hash is computed leaves the file failed', async () => {
  const g = guest({});
  await g.e.onControl(g.p, { type: 'file-start', idx: 0 } as Control);
  for (const [i, c] of DATA.entries()) await g.e.onChunk(g.p, 0, i, c);
  const hash = await hashOf(DATA);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  g.e.download!.current!.hasher = { add: async () => {}, digest: async () => (await gate, hash) } as unknown as ChunkHasher;
  const end = g.e.onControl(g.p, { type: 'file-end', idx: 0, hash, chunks: 2 });
  g.e.cancelAll();
  release();
  await end;
  assert.equal(g.e.fileState.get(0), 'failed');
});

test('when streaming cannot open, the file is buffered in memory and still verifies', async () => {
  const g = guest(async () => { throw new Error('service worker did not answer'); });
  await sendFile(g);
  assert.equal(g.e.fileState.get(0), 'verified');
  assert.ok(g.e.fileUrls.has(0), 'in-memory Blob URL');
  assert.match(g.e.logs.map((l) => l.text).join(), /buffering in memory/);
});

test('a file the browser never saved is failed, not verified, and the download goes on', async () => {
  const g = guest({ finish: () => Promise.reject(new Error('download cancelled')) });
  await sendFile(g);
  assert.equal(g.e.fileState.get(0), 'failed');
  assert.match(g.errs().join(), /a\.bin.*download cancelled/);
  assert.ok(g.e.download, 'the rest of the download continues');
  assert.equal(g.cancels(), 0);
});

test('a stall while the browser finishes a file stops the whole download', async () => {
  const g = guest({ finish: () => Promise.reject(new Error('download stalled: service worker lost the stream')) });
  await sendFile(g);
  assert.equal(g.e.fileState.get(0), 'failed');
  assert.equal(g.e.download, null);
  assert.equal(g.cancels(), 1);
});

test('a file the browser saved is verified', async () => {
  const g = guest({});
  await sendFile(g);
  assert.equal(g.e.fileState.get(0), 'verified');
});
