// Engine logic behind drag & drop: staging (dedupe) and drag-to-reorder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeldSink, PeerDropEngine } from '../lib/engine';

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
  const fake = { write: async (d: Uint8Array) => void log.push(`w${d[0]}`), finish: (l: Uint8Array | null) => void log.push(`f${l?.[0] ?? '-'}`), abort: () => void log.push('a') };
  const h = new HeldSink(fake);
  await h.push(Uint8Array.of(1)); await h.push(Uint8Array.of(2)); await h.push(Uint8Array.of(3));
  assert.deepEqual(log, ['w1', 'w2']);
  h.finish();
  assert.deepEqual(log, ['w1', 'w2', 'f3']);
});
test('HeldSink on an empty file finishes with nothing; abort never finishes', async () => {
  const log: string[] = [];
  const fake = { write: async () => void log.push('w'), finish: (l: Uint8Array | null) => void log.push(`f${l ? 'x' : '-'}`), abort: () => void log.push('a') };
  new HeldSink(fake).finish();
  const h = new HeldSink(fake); await h.push(Uint8Array.of(9)); h.abort();
  assert.deepEqual(log, ['f-', 'a']);
});
