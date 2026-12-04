import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK,
  ChunkHasher,
  b64uDecode,
  b64uEncode,
  bytesParts,
  decodeFrame,
  deriveKey,
  encodeChunk,
  encodeControl,
  fmtDuration,
  hashBlob,
  newShareSecret,
  open,
  safePathParts,
  seal,
} from '../lib/protocol';

/** getRandomValues is capped at 64 KiB per call. */
function rand(n: number) {
  const out = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536) crypto.getRandomValues(out.subarray(o, Math.min(n, o + 65536)));
  return out;
}

test('base64url round-trips arbitrary bytes and rejects junk', () => {
  const bytes = crypto.getRandomValues(new Uint8Array(1000));
  const s = b64uEncode(bytes);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(b64uDecode(s), bytes);
  assert.throws(() => b64uDecode('abc$'));
});

test('seal/open round-trip; wrong key and tampering are rejected', async () => {
  const secret = newShareSecret();
  const key = await deriveKey(secret);
  const msg = new TextEncoder().encode('hello peerdrop');
  const sealed = await seal(key, msg);
  assert.equal(sealed.length, 12 + msg.length + 16);
  assert.deepEqual(await open(key, sealed), msg);

  const other = await deriveKey(newShareSecret());
  await assert.rejects(open(other, sealed));

  const tampered = sealed.slice();
  tampered[20] ^= 1;
  await assert.rejects(open(key, tampered));
});

test('password changes the derived key', async () => {
  const secret = newShareSecret();
  const withPw = await deriveKey(secret, 'hunter2');
  const sealed = await seal(withPw, new Uint8Array([1, 2, 3]));
  await assert.rejects(open(await deriveKey(secret), sealed));
  await assert.rejects(open(await deriveKey(secret, 'wrong'), sealed));
  assert.deepEqual(await open(await deriveKey(secret, 'hunter2'), sealed), new Uint8Array([1, 2, 3]));
});

test('frames encode and decode', () => {
  const c = decodeFrame(encodeControl({ type: 'request', files: [0, 2] }));
  assert.deepEqual(c, { kind: 'control', msg: { type: 'request', files: [0, 2] } });
  const data = rand(CHUNK);
  const f = decodeFrame(encodeChunk(7, 123456, data));
  assert.equal(f.kind, 'chunk');
  if (f.kind === 'chunk') {
    assert.equal(f.file, 7);
    assert.equal(f.chunk, 123456);
    assert.deepEqual(f.data, data);
  }
  assert.throws(() => decodeFrame(new Uint8Array([9])));
  assert.throws(() => decodeFrame(new Uint8Array([0, ...new TextEncoder().encode('"str"')])));
});

test('a sealed full chunk fits a 64 KiB DataChannel message', async () => {
  const key = await deriveKey(newShareSecret());
  const sealed = await seal(key, encodeChunk(0, 0, new Uint8Array(CHUNK)));
  assert.ok(sealed.length <= 64 * 1024, `sealed=${sealed.length}`);
});

test('streaming chunk hash equals hashBlob for the same bytes', async () => {
  const bytes = rand(CHUNK * 3 + 1234);
  const h = new ChunkHasher();
  for (let o = 0; o < bytes.length; o += CHUNK) await h.add(bytes.subarray(o, o + CHUNK));
  assert.equal(await h.digest(), await hashBlob(new Blob([bytes])));
  const changed = bytes.slice();
  changed[5] ^= 1;
  assert.notEqual(await h.digest(), await hashBlob(new Blob([changed])));
});

test('safePathParts blocks traversal and reserved characters', () => {
  assert.deepEqual(safePathParts('../../etc/passwd'), ['etc', 'passwd']);
  assert.deepEqual(safePathParts('a\\..\\b/./c'), ['a', 'b', 'c']);
  assert.deepEqual(safePathParts('dir/we:ird*name?.txt'), ['dir', 'we_ird_name_.txt']);
  assert.deepEqual(safePathParts('..'), ['file']);
});

test('formatters', () => {
  assert.deepEqual(bytesParts(0), ['0', 'B']);
  assert.deepEqual(bytesParts(142_800_000), ['143', 'MB']);
  assert.deepEqual(bytesParts(56_700_000_000), ['56.7', 'GB']);
  assert.equal(fmtDuration(262), '00:04:22');
  assert.equal(fmtDuration(NaN), '--:--:--');
});
