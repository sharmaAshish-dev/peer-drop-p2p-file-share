// Wire protocol + crypto shared by the browser engine and the Node tests.
// Every frame between peers is AES-256-GCM sealed: iv(12) || ciphertext+tag.
// Plaintext: [0][JSON control]  or  [1][u32 fileIdx][u32 chunkIdx][bytes].

export const CHUNK = 64 * 1024 - 64; // sealed frame stays <= 64 KiB (safe DataChannel message size)
export const READ_BLOCK = CHUNK * 32; // read 2 MiB from disk at a time
export const ACK_EVERY = 32;
export const WINDOW_DIRECT = 256; // max un-acked chunks in flight (~16 MiB)
export const WINDOW_RELAY = 64; // ~4 MiB through the relay
export const MAX_BUFFERED = 8 * 1024 * 1024; // DataChannel send buffer ceiling (Chrome closes the channel at 16 MiB)
export const BUFFERED_LOW = 2 * 1024 * 1024; // refill when the buffer drains to this

export interface FileMeta {
  idx: number;
  name: string;
  path: string;
  size: number;
  type: string;
  /** SHA-256 over per-chunk SHA-256 digests ("chunk-tree"), hex; null until computed. */
  hash: string | null;
}

export type Control =
  | { type: 'hello'; name: string }
  | { type: 'manifest'; files: FileMeta[]; message: string; sender: string }
  | { type: 'request'; files: number[] }
  | { type: 'file-start'; idx: number }
  | { type: 'file-end'; idx: number; hash: string; chunks: number }
  | { type: 'complete' }
  | { type: 'done'; bytes: number }
  | { type: 'ack'; chunks: number }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'cancel'; reason?: string }
  | { type: 'ping'; t: number }
  | { type: 'pong'; t: number }
  | { type: 'text'; body: string };

export type Frame =
  | { kind: 'control'; msg: Control }
  | { kind: 'chunk'; file: number; chunk: number; data: Uint8Array };

const te = new TextEncoder();
const td = new TextDecoder();

// ------------------------------------------------------------------ base64url
export function b64uEncode(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64uDecode(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('invalid base64url');
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ------------------------------------------------------------------ crypto
export const newShareSecret = () => crypto.getRandomValues(new Uint8Array(32));

/** Key = HKDF(secret || PBKDF2(password, secret)). The secret travels only in the URL #fragment. */
export async function deriveKey(secret: Uint8Array, password?: string): Promise<CryptoKey> {
  let ikm: Uint8Array = secret;
  if (password) {
    const pw = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: secret as BufferSource, iterations: 310_000, hash: 'SHA-256' }, pw, 256),
    );
    ikm = new Uint8Array(secret.length + bits.length);
    ikm.set(secret);
    ikm.set(bits, secret.length);
  }
  const base = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: te.encode('peerdrop/v1/salt'), info: te.encode('peerdrop/v1/aes-gcm') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function seal(key: CryptoKey, plain: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

/** Throws if the key is wrong or the frame was tampered with. */
export async function open(key: CryptoKey, data: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u8.length < 12 + 16) throw new Error('frame too short');
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12) as BufferSource }, key, u8.subarray(12) as BufferSource),
  );
}

// ------------------------------------------------------------------ frames
export function encodeControl(msg: Control): Uint8Array {
  const body = te.encode(JSON.stringify(msg));
  const out = new Uint8Array(1 + body.length);
  out[0] = 0;
  out.set(body, 1);
  return out;
}

export function encodeChunk(file: number, chunk: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(9 + data.length);
  const dv = new DataView(out.buffer);
  out[0] = 1;
  dv.setUint32(1, file);
  dv.setUint32(5, chunk);
  out.set(data, 9);
  return out;
}

export function decodeFrame(u8: Uint8Array): Frame {
  if (u8.length < 1) throw new Error('empty frame');
  if (u8[0] === 0) {
    const msg = JSON.parse(td.decode(u8.subarray(1)));
    if (typeof msg !== 'object' || msg === null || typeof msg.type !== 'string') throw new Error('bad control');
    return { kind: 'control', msg: msg as Control };
  }
  if (u8[0] === 1) {
    if (u8.length < 9) throw new Error('short chunk');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return { kind: 'chunk', file: dv.getUint32(1), chunk: dv.getUint32(5), data: u8.subarray(9) };
  }
  throw new Error(`unknown frame type ${u8[0]}`);
}

// ------------------------------------------------------------------ integrity
const toHex = (u8: Uint8Array) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

/** Streaming-friendly file hash: SHA-256 of the concatenated SHA-256 of each CHUNK-sized piece. */
export class ChunkHasher {
  private digests: Uint8Array[] = [];
  async add(chunk: Uint8Array) {
    this.digests.push(new Uint8Array(await crypto.subtle.digest('SHA-256', chunk as BufferSource)));
  }
  async digest(): Promise<string> {
    const all = new Uint8Array(this.digests.length * 32);
    this.digests.forEach((d, i) => all.set(d, i * 32));
    return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', all)));
  }
}

export async function hashBlob(blob: Blob, onProgress?: (done: number) => void): Promise<string> {
  const h = new ChunkHasher();
  for (let off = 0; off < blob.size; off += READ_BLOCK) {
    const block = new Uint8Array(await blob.slice(off, Math.min(blob.size, off + READ_BLOCK)).arrayBuffer());
    for (let o = 0; o < block.length; o += CHUNK) await h.add(block.subarray(o, o + CHUNK));
    onProgress?.(Math.min(blob.size, off + READ_BLOCK));
  }
  return h.digest();
}

// ------------------------------------------------------------------ paths & formatting
/** Turns an untrusted relative path into safe segments (no traversal, no reserved characters). */
export function safePathParts(path: string): string[] {
  const parts = path
    .split(/[\\/]+/)
    .map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim().slice(0, 200))
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? parts : ['file'];
}

export function bytesParts(n: number): [string, string] {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return [i === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2), units[i]!];
}
export const fmtBytes = (n: number) => bytesParts(n).join(' ');

export function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--:--';
  const s = Math.round(sec);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return [hh, mm, s % 60].map((x) => String(x).padStart(2, '0')).join(':');
}

export const shortHash = (h: string | null) => (h ? `${h.slice(0, 4)}…${h.slice(-4)}` : '········');
export const shortId = (id: string) => `#${id.slice(0, 4)}..${id.slice(-3)}`.toLowerCase();

// ------------------------------------------------------------------ route & download headers
export type Route = 'local' | 'internet' | 'turn' | null;

const PRIVATE_V4 = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;
const PRIVATE_V6 = /^(::1$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/;

/** Peer-card label for the selected ICE pair: relayed, on a private address, or public. */
export function routeOf(candidateType: string | null, address: string | null): Route {
  if (candidateType === null && address === null) return null;
  if (candidateType === 'relay') return 'turn';
  if (address === null) return candidateType === 'host' ? 'local' : 'internet';
  const a = address.toLowerCase().split('%')[0]!;
  return a.endsWith('.local') || PRIVATE_V4.test(a) || PRIVATE_V6.test(a) ? 'local' : 'internet';
}

/** Peer-card text for a direct link's route. */
export const routeLabel = (r: Route): string =>
  r === 'turn' ? 'Via TURN server' : r === 'local' ? 'Direct · local network' : r === 'internet' ? 'Direct · via internet' : 'Direct';
export const INTERNET_WARNING = 'Speed limited by your internet upload. Turning off client isolation on the router allows a local link.';

/** Content-Disposition for a streamed download: ASCII fallback plus the exact UTF-8 name. */
export function contentDisposition(name: string): string {
  name = name.toWellFormed(); // the name comes from the peer; a lone surrogate would make encodeURIComponent throw
  const ascii = name.replace(/[^\x20-\x7e]|["\\/%]/g, '_'); // some agents percent-decode the fallback
  const star = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}
