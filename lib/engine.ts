// PeerDropEngine: everything that is not UI. Signaling (Socket.IO), WebRTC peers with an encrypted
// WebSocket relay fallback, chunked + encrypted transfers with flow control, telemetry and logs.
// React subscribes through subscribe()/getVersion() (useSyncExternalStore) and reads fields directly.
import { io, type Socket } from 'socket.io-client';
import type {
  AckResult,
  ClientConfig,
  ClientToServerEvents,
  HistoryEntry,
  ServerToClientEvents,
  SignalData,
} from '@/shared/events';
import {
  ACK_EVERY,
  CHUNK,
  ChunkHasher,
  BUFFERED_LOW,
  MAX_BUFFERED,
  READ_BLOCK,
  WINDOW_DIRECT,
  WINDOW_RELAY,
  b64uDecode,
  b64uEncode,
  decodeFrame,
  deriveKey,
  encodeChunk,
  encodeControl,
  fmtBytes,
  hashBlob,
  newShareSecret,
  open,
  safePathParts,
  seal,
  shortId,
  type Control,
  type FileMeta,
} from './protocol';
import { canStreamDownloads, openStreamDownload, type StreamSink } from './stream-download';

type PeerDropSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type LogLevel = 'info' | 'ok' | 'warn' | 'err' | 'msg';
export type LogCat = 'conn' | 'xfer' | 'sys' | 'chat';
export interface LogEntry {
  id: number;
  t: number;
  level: LogLevel;
  cat: LogCat;
  text: string;
}

export interface Settings {
  direct: boolean;
  autoFallback: boolean;
  maxPeers: number;
  uploadCapMBs: number;
  parallelUploads: number;
  displayName: string;
  saveToFolder: boolean;
}

export interface LocalFile {
  meta: FileMeta;
  file: File;
  hashing: number | null; // bytes hashed so far, null when idle/done
}

export type FileRxState = 'queued' | 'active' | 'verified' | 'mismatch' | 'failed';
export type GuestPhase = 'password' | 'connecting' | 'ready' | 'receiving' | 'done' | 'closed' | 'error';

interface Upload {
  idxs: number[];
  total: number;
  done: number;
  chunksSent: number;
  chunksAcked: number;
  remotePaused: boolean;
  cancel: boolean;
  active: boolean;
  startedAt: number;
  currentIdx: number;
}

interface Download {
  idxs: number[];
  total: number;
  done: number;
  chunksWritten: number;
  startedAt: number;
  dir: FileSystemDirectoryHandle | null;
  stream: boolean;
  current: {
    idx: number;
    expected: number;
    received: number;
    hasher: ChunkHasher;
    writable: FileSystemWritableFileStream | null;
    parts: Uint8Array[] | null;
    sink: HeldSink | null;
  } | null;
}

/** Keeps the latest chunk back from a StreamSink, so a file only completes in the browser once its hash verifies. */
export class HeldSink {
  private held: Uint8Array | null = null;
  constructor(private sink: StreamSink) {}
  async push(data: Uint8Array) {
    const prev = this.held;
    this.held = data;
    if (prev) await this.sink.write(prev);
  }
  /** Resolves once the browser has read the whole file; rejects if it cancelled, failed or lost the stream. */
  finish() {
    return this.sink.finish(this.held);
  }
  abort() {
    this.sink.abort();
  }
}

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DEFAULT_SETTINGS: Settings = {
  direct: true,
  autoFallback: true,
  maxPeers: 16,
  uploadCapMBs: 0,
  parallelUploads: 4,
  displayName: '',
  saveToFolder: false,
};
const DIRECT_TIMEOUT_MS = 8000;
const PROOF_TIMEOUT_MS = 20000;
const HISTORY_LEN = 90;

// ================================================================== Peer
export class PeerConn {
  name = '';
  mode: 'direct' | 'relay' | null = null;
  state: 'connecting' | 'connected' | 'failed' | 'closed' = 'connecting';
  rtt: number | null = null;
  ip: string | null = null;
  candidateType: string | null = null;
  bytesIn = 0;
  bytesOut = 0;
  rate = 0;
  rateHistory: number[] = [];
  lastBytes = 0;
  completed = false;
  joinedAt = Date.now();
  upload: Upload | null = null;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private rx: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private opened = false;
  /** True once the peer sent a frame that decrypted with our key, i.e. it holds the share key. */
  decryptedOnce = false;
  private failedFrames: ArrayBuffer[] = [];
  /** Outgoing frames are serialized so a relay -> direct switch can't reorder them. */
  private tx: Promise<void> = Promise.resolve();
  private txDirect = false;
  private txRelayFrames = 0;
  private rxRelayFrames = 0;
  /** After the peer switched to direct: its direct frames wait until all its relay frames are in. */
  private rxRelayTarget = 0;
  private heldDirect: ArrayBuffer[] = [];
  private directAbandoned = false;

  constructor(
    private engine: PeerDropEngine,
    readonly id: string,
    readonly initiator: boolean,
    public key: CryptoKey,
  ) {}

  get label() {
    return this.name || shortId(this.id);
  }

  async start() {
    const e = this.engine;
    if (!e.settings.direct) {
      if (this.initiator) this.useRelay(true);
      else e.signal(this.id, { kind: 'want-relay' });
      return;
    }
    this.pc = new RTCPeerConnection({ iceServers: e.config?.iceServers ?? [] });
    this.pc.onicecandidate = (ev) => {
      if (ev.candidate) e.signal(this.id, { kind: 'ice', candidate: ev.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc?.connectionState;
      if (s === 'failed') {
        if (!this.mode && this.initiator) this.fallback('ICE failed');
        else if (this.mode === 'direct') this.close('direct link failed');
        else if (this.mode === 'relay') this.dropDirect('no direct path found; staying on relay');
      }
    };
    if (this.initiator) {
      this.bindChannel(this.pc.createDataChannel('peerdrop', { ordered: true }));
      await this.pc.setLocalDescription(await this.pc.createOffer());
      e.signal(this.id, { kind: 'offer', sdp: this.pc.localDescription!.toJSON() as { type: RTCSdpType; sdp: string } });
      this.timer = setTimeout(() => !this.mode && this.fallback('no direct path in 8s'), DIRECT_TIMEOUT_MS);
    } else {
      this.pc.ondatachannel = (ev) => this.bindChannel(ev.channel);
    }
  }

  private fallback(why: string) {
    if (this.engine.settings.autoFallback) {
      this.engine.log('warn', 'conn', `${this.label}: ${why} → encrypted relay for now, still trying direct`);
      this.useRelay(true);
    } else {
      this.engine.log('err', 'conn', `${this.label}: ${why} (auto-fallback disabled)`);
      this.close('no route');
    }
  }

  private bindChannel(dc: RTCDataChannel) {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFERED_LOW;
    dc.onbufferedamountlow = () => this.engine.wake();
    dc.onmessage = (ev) => this.onDirect(ev.data as ArrayBuffer | string);
    dc.onopen = () => {
      if (this.mode === 'relay') this.upgrade();
      else {
        this.txDirect = true;
        this.setMode('direct');
      }
    };
    dc.onclose = () => {
      if (this.mode === 'direct') this.close('channel closed');
    };
  }

  async handleSignal(d: SignalData) {
    try {
      if (d.kind === 'relay') return this.useRelay(false);
      if (d.kind === 'want-relay') return this.initiator && this.useRelay(true);
      if (!this.engine.settings.direct) return; // ignoring offers: we asked for relay
      if (!this.pc) {
        if (this.directAbandoned) return; // late candidates for a direct attempt we gave up on
        await this.start();
      }
      const pc = this.pc;
      if (!pc) return;
      if (d.kind === 'offer') {
        await pc.setRemoteDescription(d.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        this.engine.signal(this.id, { kind: 'answer', sdp: pc.localDescription!.toJSON() as { type: RTCSdpType; sdp: string } });
        this.flushIce();
      } else if (d.kind === 'answer') {
        await pc.setRemoteDescription(d.sdp);
        this.flushIce();
      } else if (d.kind === 'ice') {
        if (pc.remoteDescription) await pc.addIceCandidate(d.candidate);
        else this.pendingIce.push(d.candidate);
      }
    } catch (err) {
      this.engine.log('err', 'conn', `${this.label}: signaling error ${(err as Error).message}`);
    }
  }

  private flushIce() {
    for (const c of this.pendingIce.splice(0)) this.pc?.addIceCandidate(c).catch(() => {});
  }

  useRelay(notify: boolean) {
    if (this.mode || this.state === 'closed') return; // already linked (direct won the race) or gone
    if (this.timer) clearTimeout(this.timer);
    if (notify) this.engine.signal(this.id, { kind: 'relay' });
    // Keep the direct attempt alive: slow networks often find a direct path after the timeout, and
    // the link moves over to it mid-transfer (see upgrade()).
    this.setMode('relay');
  }

  private dropDirect(why: string) {
    if (!this.pc) return;
    this.directAbandoned = true;
    this.engine.log('info', 'conn', `${this.label}: ${why}`);
    this.dc?.close();
    this.pc.close();
    this.dc = null;
    this.pc = null;
  }

  /**
   * Relay -> direct, once the DataChannel opens. The first direct message (plain text, inside the
   * DTLS channel) says how many frames we relayed, so the peer can hold our direct frames until
   * every relayed one is processed. Frames stay in order and remain end-to-end encrypted.
   */
  private upgrade() {
    this.tx = this.tx.then(() => {
      const dc = this.dc;
      if (this.state === 'closed' || !dc || dc.readyState !== 'open' || this.txDirect) return;
      dc.send(JSON.stringify({ relayed: this.txRelayFrames }));
      this.txDirect = true;
      this.mode = 'direct';
      this.engine.log('ok', 'conn', `${this.label}: direct P2P link found, moved off the relay`);
      this.engine.wake();
      this.engine.changed();
    });
  }

  private onDirect(data: ArrayBuffer | string) {
    if (typeof data === 'string') {
      try {
        const n = Number((JSON.parse(data) as { relayed?: unknown }).relayed);
        if (Number.isSafeInteger(n) && n >= 0) this.rxRelayTarget = n;
      } catch {
        /* ignore malformed */
      }
      return this.releaseDirect();
    }
    if (this.rxRelayFrames < this.rxRelayTarget) this.heldDirect.push(data);
    else this.onRaw(data);
  }

  onRelayFrame(buf: ArrayBuffer) {
    this.rxRelayFrames++;
    this.onRaw(buf);
    if (this.heldDirect.length) this.releaseDirect();
  }

  private releaseDirect() {
    if (this.rxRelayFrames < this.rxRelayTarget) return;
    for (const b of this.heldDirect.splice(0)) this.onRaw(b);
  }

  private setMode(mode: 'direct' | 'relay') {
    if (this.timer) clearTimeout(this.timer);
    this.mode = mode;
    this.state = 'connected';
    this.engine.log('ok', 'conn', `${this.label}: ${mode === 'direct' ? 'direct P2P link (WebRTC)' : 'relay link (WSS, E2E-encrypted)'}`);
    if (!this.opened) {
      this.opened = true;
      this.engine.onPeerOpen(this);
    }
    this.engine.changed();
  }

  buffered() {
    return this.mode === 'direct' ? (this.dc?.bufferedAmount ?? 0) : 0;
  }

  sendFrame(plain: Uint8Array): Promise<void> {
    if (this.state !== 'connected' || !this.mode) return Promise.reject(new Cancelled('not connected'));
    const sealing = seal(this.key, plain); // encrypt in parallel; only the hand-off is serialized
    const sent = this.tx.then(async () => {
      const sealed = await sealing;
      if (this.state !== 'connected') throw new Cancelled('not connected');
      if (this.txDirect) {
        if (this.dc?.readyState !== 'open') throw new Cancelled('channel closed');
        this.dc.send(sealed as Uint8Array<ArrayBuffer>);
      } else {
        this.engine.socket?.emit('relay', this.id, sealed.buffer as ArrayBuffer);
        this.txRelayFrames++;
      }
      this.bytesOut += sealed.length;
    });
    this.tx = sent.catch(() => {});
    return sent;
  }

  send(msg: Control) {
    return this.sendFrame(encodeControl(msg)).catch(() => {});
  }

  onRaw(buf: ArrayBuffer) {
    this.bytesIn += buf.byteLength;
    this.rx = this.rx.then(() => this.process(buf)).catch((err) => this.engine.log('err', 'xfer', `${this.label}: ${(err as Error).message}`));
  }

  private async process(buf: ArrayBuffer) {
    let plain: Uint8Array;
    try {
      plain = await open(this.key, buf);
    } catch {
      if (!this.decryptedOnce) {
        if (this.failedFrames.length < 16) this.failedFrames.push(buf);
        this.engine.onKeyError(this);
      } else {
        this.engine.log('err', 'sys', `${this.label}: integrity check failed, frame dropped`);
      }
      return;
    }
    this.decryptedOnce = true;
    const frame = decodeFrame(plain);
    if (frame.kind === 'chunk') await this.engine.onChunk(this, frame.file, frame.chunk, frame.data);
    else await this.engine.onControl(this, frame.msg);
  }

  retryWithKey(key: CryptoKey) {
    this.key = key;
    for (const b of this.failedFrames.splice(0)) this.onRaw(b);
  }

  async refreshStats() {
    if (this.mode !== 'direct' || !this.pc) return;
    try {
      const stats = await this.pc.getStats();
      let pair: RTCIceCandidatePairStats | undefined;
      stats.forEach((s) => {
        if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
      });
      if (!pair) stats.forEach((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && (pair = s));
      if (!pair) return;
      const remote = stats.get(pair.remoteCandidateId);
      if (remote) {
        this.ip = remote.address || remote.ip || null;
        this.candidateType = remote.candidateType ?? null;
      }
    } catch {
      /* stats are best effort */
    }
  }

  close(reason: string) {
    if (this.state === 'closed') return;
    if (this.timer) clearTimeout(this.timer);
    this.state = 'closed';
    if (this.upload) this.upload.cancel = true;
    this.engine.wake();
    this.dc?.close();
    this.pc?.close();
    this.engine.onPeerClosed(this, reason);
  }
}

// ================================================================== Engine
export class PeerDropEngine {
  // ---- reactive plumbing
  version = 0;
  private listeners = new Set<() => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  changed(now = false) {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.version++;
      this.listeners.forEach((f) => f());
    }, now ? 0 : 90);
  }

  // ---- state
  role: 'seeder' | 'guest' = 'seeder';
  socket: PeerDropSocket | null = null;
  socketState: 'connecting' | 'online' | 'offline' = 'connecting';
  nodeId = '';
  config: ClientConfig | null = null;
  settings: Settings = { ...DEFAULT_SETTINGS };
  logs: LogEntry[] = [];
  private logSeq = 0;
  peers = new Map<string, PeerConn>();
  throughput: number[] = Array(HISTORY_LEN).fill(0);
  peakRate = 0;
  paused = false;
  history: HistoryEntry[] = [];
  startedAt = Date.now();
  onlineMs = 0;
  lastOnlineAt: number | null = null;
  focusedPeer: string | null = null;

  // seeder
  roomCode: string | null = null;
  shareLink: string | null = null;
  files: LocalFile[] = [];
  message = '';
  password = '';
  opening = false;
  private key: CryptoKey | null = null;
  private activeUploads = 0;
  private capTokens = 0;
  private capLast = performance.now();

  // guest
  phase: GuestPhase = 'connecting';
  guestError = '';
  manifest: FileMeta[] = [];
  remoteMessage = '';
  remoteSender = '';
  selection = new Set<number>();
  fileState = new Map<number, FileRxState>();
  fileUrls = new Map<number, string>();
  download: Download | null = null;
  /** Seam for tests. */
  openStream = openStreamDownload;
  private hashParams: { r: string; k: string; p: boolean } | null = null;
  private secret: Uint8Array | null = null;
  passwordError = '';

  private timers: ReturnType<typeof setInterval>[] = [];
  private wakeLock: WakeLockSentinel | null = null;
  private ownerToken = '';
  private started = false;

  // ================================================================ lifecycle
  start() {
    if (this.started) return;
    this.started = true;
    try {
      this.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('peerdrop.settings') || localStorage.getItem('beam.settings') || '{}') };
    } catch {
      /* defaults */
    }
    // Migrates keys from the app's earlier name so settings and session history survive the rename.
    this.ownerToken =
      localStorage.getItem('peerdrop.owner') || localStorage.getItem('beam.owner') || b64uEncode(crypto.getRandomValues(new Uint8Array(24)));
    localStorage.setItem('peerdrop.owner', this.ownerToken);
    localStorage.removeItem('beam.owner');

    const hp = new URLSearchParams(location.hash.slice(1));
    if (hp.get('r') && hp.get('k')) {
      this.role = 'guest';
      this.hashParams = { r: hp.get('r')!, k: hp.get('k')!, p: hp.get('p') === '1' };
      this.phase = this.hashParams.p ? 'password' : 'connecting';
    }
    if (!window.isSecureContext || !crypto.subtle) {
      this.log('err', 'sys', 'Not a secure context: WebCrypto/WebRTC need HTTPS or localhost.');
    }
    this.log('info', 'sys', `Node boot · role=${this.role.toUpperCase()}`);
    this.connectSocket();

    this.timers.push(setInterval(() => this.sampleRates(), 1000));
    this.timers.push(setInterval(() => this.pingPeers(), 2000));
    this.timers.push(setInterval(() => this.peers.forEach((p) => p.refreshStats()), 3000));
    window.addEventListener('beforeunload', this.beforeUnload);
    // Pasting another PeerDrop link into this tab only changes the #fragment (no page load): start fresh.
    const bootHash = new URLSearchParams(location.hash.slice(1));
    window.addEventListener('hashchange', () => {
      const now = new URLSearchParams(location.hash.slice(1));
      if (now.get('r') !== bootHash.get('r') || now.get('k') !== bootHash.get('k')) location.reload();
    });
  }

  private beforeUnload = (e: BeforeUnloadEvent) => {
    if ((this.role === 'seeder' && this.roomCode && this.peers.size) || this.download) e.preventDefault();
  };

  private connectSocket() {
    const s: PeerDropSocket = io({ transports: ['websocket'], reconnectionDelayMax: 5000 });
    this.socket = s;
    s.on('connect', () => {
      this.socketState = 'online';
      this.nodeId = s.id ?? '';
      this.lastOnlineAt = Date.now();
      this.log('ok', 'conn', `Signaling online · node ${shortId(this.nodeId)}`);
      s.emit('getConfig', (r) => {
        if (r.success) this.config = r.config;
        this.changed();
        if (this.role === 'guest' && this.phase === 'connecting') this.joinAsGuest();
      });
      if (this.role === 'seeder') this.refreshHistory();
      this.changed();
    });
    s.on('disconnect', () => {
      if (this.lastOnlineAt) this.onlineMs += Date.now() - this.lastOnlineAt;
      this.lastOnlineAt = null;
      this.socketState = 'offline';
      this.log('warn', 'conn', 'Signaling offline · direct links stay up, relay links pause');
      if (this.roomCode) {
        this.log('warn', 'sys', `Session ${this.roomCode} dropped by server; new joins need a new session`);
        this.roomCode = null;
        this.shareLink = null;
      }
      this.changed();
    });
    s.on('connect_error', () => {
      this.socketState = 'offline';
      this.changed();
    });
    s.on('peerJoined', ({ peerId }) => this.onPeerJoined(peerId));
    s.on('peerLeft', ({ peerId }) => this.peers.get(peerId)?.close('left'));
    s.on('signal', ({ senderId, data }) => this.peers.get(senderId)?.handleSignal(data));
    s.on('relay', (senderId, payload) => this.peers.get(senderId)?.onRelayFrame(payload));
    s.on('roomClosed', ({ reason }) => {
      if (this.role !== 'guest') return;
      const busy = this.download !== null;
      this.peers.forEach((p) => p.mode === 'relay' && p.close(reason));
      if (busy && [...this.peers.values()].some((p) => p.mode === 'direct' && p.state === 'connected')) {
        this.log('warn', 'conn', 'Sender left signaling; finishing over the direct link');
        return;
      }
      this.phase = this.phase === 'done' ? 'done' : 'closed';
      this.guestError =
        reason === 'kicked'
          ? 'The sender removed you from this session.'
          : reason === 'server-restart'
            ? 'The PeerDrop server restarted. Ask the sender for a new link.'
            : 'The sender closed this session.';
      this.log('warn', 'conn', this.guestError);
      this.changed();
    });
  }

  signal(to: string, data: SignalData) {
    this.socket?.emit('signal', { targetId: to, data });
  }

  log(level: LogLevel, cat: LogCat, text: string) {
    this.logs.push({ id: ++this.logSeq, t: Date.now(), level, cat, text });
    if (this.logs.length > 600) this.logs.splice(0, this.logs.length - 600);
    this.changed();
  }

  updateSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    localStorage.setItem('peerdrop.settings', JSON.stringify(this.settings));
    localStorage.removeItem('beam.settings');
    this.changed();
  }

  // ================================================================ seeder: files & session
  /** Stages files (from picker, drop or paste). Skips exact duplicates. Returns how many were added. */
  addFiles(list: { file: File; path: string }[]): number {
    const key = (path: string, f: File) => `${path}\u0000${f.size}\u0000${f.lastModified}`;
    const seen = new Set(this.files.map((f) => key(f.meta.path, f.file)));
    let added = 0;
    for (const { file, path } of list) {
      const p = path || file.name;
      if (seen.has(key(p, file))) continue;
      seen.add(key(p, file));
      this.files.push({
        meta: { idx: this.files.length, name: file.name, path: p, size: file.size, type: file.type, hash: null },
        file,
        hashing: null,
      });
      added++;
    }
    const skipped = list.length - added;
    if (added) this.log('info', 'xfer', `+${added} object(s) staged`);
    if (skipped) this.log('info', 'xfer', `${skipped} duplicate object(s) skipped`);
    if (!added) return 0;
    this.hashQueue();
    if (this.roomCode) this.publishManifest();
    this.changed();
    return added;
  }

  removeFile(idx: number) {
    if (this.roomCode) return; // indices are part of the live protocol once shared
    this.files.splice(idx, 1);
    this.reindex();
  }

  /** Transfer order = list order. Only before sharing: indices are protocol identifiers once a session is open. */
  setOrder(order: LocalFile[]) {
    if (this.roomCode || order.length !== this.files.length) return;
    this.files = order;
    this.reindex();
  }

  moveFile(idx: number, delta: -1 | 1) {
    const to = idx + delta;
    if (this.roomCode || to < 0 || to >= this.files.length) return;
    const next = this.files.slice();
    [next[idx], next[to]] = [next[to]!, next[idx]!];
    this.setOrder(next);
  }

  private reindex() {
    this.files.forEach((f, i) => (f.meta.idx = i));
    this.changed();
  }

  private hashing = false;
  private async hashQueue() {
    if (this.hashing) return;
    this.hashing = true;
    try {
      for (let f = this.files.find((x) => !x.meta.hash); f; f = this.files.find((x) => !x.meta.hash)) {
        const lf = f;
        lf.hashing = 0;
        lf.meta.hash = await hashBlob(lf.file, (d) => {
          lf.hashing = d;
          this.changed();
        });
        lf.hashing = null;
        this.changed();
      }
      if (this.roomCode) this.publishManifest();
    } catch (err) {
      this.log('err', 'sys', `Hashing failed: ${(err as Error).message}`);
    } finally {
      this.hashing = false;
    }
  }

  get totalBytes() {
    return this.files.reduce((s, f) => s + f.meta.size, 0);
  }

  private manifestMsg(): Control {
    return {
      type: 'manifest',
      files: this.files.map((f) => f.meta),
      message: this.message.slice(0, 2000),
      sender: this.settings.displayName.slice(0, 60),
    };
  }

  private async publishManifest() {
    if (!this.key || !this.roomCode) return;
    const msg = this.manifestMsg();
    this.peers.forEach((p) => p.state === 'connected' && p.send(msg));
    const plain = encodeControl(msg);
    const cipher = plain.length < 300_000 ? b64uEncode(await seal(this.key, plain)) : null;
    this.socket?.emit('updateRoomMeta', { fileCount: this.files.length, totalBytes: this.totalBytes, manifestCipher: cipher });
  }

  async openSession() {
    if (!this.socket || this.socketState !== 'online' || this.roomCode || this.opening) return;
    this.opening = true;
    this.changed();
    try {
      const secret = newShareSecret();
      this.key = await deriveKey(secret, this.password || undefined);
      const res = await new Promise<AckResult<{ roomCode: string; peerId: string }>>((r) =>
        this.socket!.emit('createRoom', { ownerToken: this.ownerToken }, r),
      );
      if (!res.success) throw new Error(res.message);
      this.roomCode = res.roomCode;
      const hash = `r=${res.roomCode}&k=${b64uEncode(secret)}${this.password ? '&p=1' : ''}`;
      this.shareLink = `${location.origin}/#${hash}`;
      this.log('ok', 'sys', `Session ${res.roomCode} open · AES-256-GCM key minted${this.password ? ' + password' : ''}`);
      await this.publishManifest();
      this.refreshHistory();
    } catch (err) {
      this.log('err', 'sys', `Could not open session: ${(err as Error).message}`);
    } finally {
      this.opening = false;
      this.changed();
    }
  }

  closeSession() {
    this.peers.forEach((p) => p.close('session closed'));
    this.socket?.emit('leaveRoom');
    if (this.roomCode) this.log('warn', 'sys', `Session ${this.roomCode} closed`);
    this.roomCode = null;
    this.shareLink = null;
    this.key = null;
    this.changed();
    setTimeout(() => this.refreshHistory(), 400);
  }

  /** New secret + new room code; every current peer is dropped and the old link dies. */
  async regenerateKeys() {
    if (this.role !== 'seeder') return;
    this.closeSession();
    this.log('info', 'sys', 'Rotating keys…');
    await this.openSession();
  }

  flushPeers() {
    const n = this.peers.size;
    this.peers.forEach((p) => {
      if (this.role === 'seeder') this.socket?.emit('kickPeer', { peerId: p.id });
      p.close('flushed');
    });
    this.log('warn', 'conn', `Peer list flushed (${n})`);
  }

  kick(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    this.socket?.emit('kickPeer', { peerId: id });
    p.close('kicked');
  }

  refreshHistory() {
    this.socket?.emit('getHistory', { ownerToken: this.ownerToken }, (r) => {
      if (r.success) {
        this.history = r.rooms;
        this.changed();
      }
    });
  }

  private onPeerJoined(id: string) {
    if (this.role !== 'seeder' || !this.key) return;
    if (this.peers.size >= this.settings.maxPeers) {
      this.socket?.emit('kickPeer', { peerId: id });
      this.log('warn', 'conn', `${shortId(id)} refused · peer limit ${this.settings.maxPeers}`);
      return;
    }
    const p = new PeerConn(this, id, true, this.key);
    this.peers.set(id, p);
    this.log('info', 'conn', `PEER_CONNECTING ${shortId(id)}`);
    p.start().catch((err) => this.log('err', 'conn', `${p.label}: ${(err as Error).message}`));
    // Knowing the room code is not enough: a peer must prove it holds the key (send one frame that
    // decrypts) or it is dropped, so code-guessers can't squat receiver slots.
    setTimeout(() => {
      if (this.peers.get(id) === p && !p.decryptedOnce) {
        this.log('warn', 'conn', `${p.label} dropped · no valid encrypted frame within ${PROOF_TIMEOUT_MS / 1000}s`);
        this.kick(id);
      }
    }, PROOF_TIMEOUT_MS);
    this.changed();
  }

  onPeerOpen(p: PeerConn) {
    p.send({ type: 'hello', name: this.settings.displayName });
    if (this.role === 'seeder') p.send(this.manifestMsg());
  }

  onPeerClosed(p: PeerConn, reason: string) {
    this.peers.delete(p.id);
    this.log(reason === 'left' ? 'info' : 'warn', 'conn', `${p.label} disconnected (${reason})`);
    if (this.role === 'guest' && this.download) this.abortDownload('connection lost');
    if (this.role === 'guest' && this.phase !== 'done' && this.phase !== 'closed' && !this.peers.size) {
      this.phase = 'closed';
      this.guestError ||= 'Connection to the sender was lost.';
    }
    this.updateWakeLock();
    this.changed();
  }

  onKeyError(p: PeerConn) {
    if (this.role === 'guest') {
      if (this.phase !== 'password') {
        this.phase = 'password';
        this.passwordError = this.hashParams?.p ? 'Wrong password.' : 'This link’s key does not match.';
        this.log('err', 'sys', 'Decryption failed · wrong password or corrupted link');
        this.changed();
      }
    } else {
      this.log('err', 'sys', `${p.label}: could not decrypt (peer has wrong password)`);
    }
  }

  // ================================================================ guest
  async submitPassword(pw: string) {
    if (!this.hashParams) return;
    this.passwordError = '';
    this.phase = 'connecting';
    this.changed();
    try {
      this.secret ??= b64uDecode(this.hashParams.k);
      const key = await deriveKey(this.secret, pw);
      const connected = [...this.peers.values()];
      if (connected.length) connected.forEach((p) => p.retryWithKey(key));
      else await this.joinAsGuest(key);
    } catch (err) {
      this.phase = 'error';
      this.guestError = (err as Error).message;
      this.changed();
    }
  }

  private guestKey: CryptoKey | null = null;
  private joining = false;

  private async joinAsGuest(key?: CryptoKey) {
    if (!this.hashParams || !this.socket || this.joining || this.peers.size) return;
    if (this.hashParams.p && !key) return; // waiting for password
    this.joining = true;
    try {
      this.secret ??= b64uDecode(this.hashParams.k);
      this.guestKey = key ?? (await deriveKey(this.secret));
      const code = this.hashParams.r;
      const peek = await new Promise<AckResult<{ room: { manifestCipher: string | null; fileCount: number; totalBytes: number } }>>((r) =>
        this.socket!.emit('peekRoom', { roomCode: code }, r),
      );
      if (!peek.success) throw new Error(peek.message);
      if (peek.room.manifestCipher) {
        try {
          const frame = decodeFrame(await open(this.guestKey, b64uDecode(peek.room.manifestCipher)));
          if (frame.kind === 'control' && frame.msg.type === 'manifest') this.applyManifest(frame.msg);
          this.log('ok', 'sys', 'Manifest preview decrypted locally');
        } catch {
          this.phase = 'password';
          this.passwordError = this.hashParams.p ? 'Wrong password.' : 'This link’s key does not match.';
          this.changed();
          return;
        }
      }
      const res = await new Promise<AckResult<{ roomCode: string; peerId: string; seederId: string }>>((r) =>
        this.socket!.emit('joinRoom', { roomCode: code }, r),
      );
      if (!res.success) throw new Error(res.message);
      this.roomCode = res.roomCode;
      this.shareLink = location.href;
      const p = new PeerConn(this, res.seederId, false, this.guestKey);
      this.peers.set(res.seederId, p);
      this.log('info', 'conn', `Joined ${code} · negotiating with seeder ${shortId(res.seederId)}`);
      await p.start();
      if (!this.manifest.length) this.phase = 'connecting';
      else this.phase = 'ready';
    } catch (err) {
      this.phase = 'error';
      this.guestError = (err as Error).message;
      this.log('err', 'conn', this.guestError);
    } finally {
      this.joining = false;
      this.changed();
    }
  }

  private applyManifest(m: Extract<Control, { type: 'manifest' }>) {
    const firstTime = !this.manifest.length;
    this.manifest = (Array.isArray(m.files) ? m.files.slice(0, 100_000) : []).map((f) => ({
      ...f,
      // Sender-controlled: it feeds Blob types and DownloadURL ("mime:name:url"), so allow only real MIME syntax.
      type: typeof f.type === 'string' && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(f.type) ? f.type : 'application/octet-stream',
      size: Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : 0,
    }));
    this.remoteMessage = String(m.message || '').slice(0, 2000);
    this.remoteSender = String(m.sender || '').slice(0, 60);
    for (const f of this.manifest) {
      if (firstTime || !this.fileState.has(f.idx)) this.selection.add(f.idx);
      if (!this.fileState.has(f.idx)) this.fileState.set(f.idx, 'queued');
    }
    if (this.phase === 'connecting') this.phase = 'ready';
    this.changed();
  }

  toggleSelect(idx: number) {
    if (this.selection.has(idx)) this.selection.delete(idx);
    else this.selection.add(idx);
    this.changed();
  }
  selectAll(on: boolean) {
    this.selection = new Set(on ? this.manifest.map((f) => f.idx) : []);
    this.changed();
  }

  /** Must be called from a click handler (folder picker needs user activation). */
  async startDownload() {
    const seeder = [...this.peers.values()][0];
    if (!seeder || seeder.state !== 'connected' || this.download) return;
    const idxs = this.manifest.filter((f) => this.selection.has(f.idx) && this.fileState.get(f.idx) !== 'verified').map((f) => f.idx);
    if (!idxs.length) return;
    let dir: FileSystemDirectoryHandle | null = null;
    const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (this.settings.saveToFolder && picker) {
      try {
        dir = await picker({ mode: 'readwrite', id: 'peerdrop' });
      } catch {
        return; // user cancelled the picker
      }
    }
    const stream = !dir && (await canStreamDownloads());
    if (this.download) return; // a second click started one while we waited
    const total = idxs.reduce((s, i) => s + (this.manifest.find((f) => f.idx === i)?.size ?? 0), 0);
    this.download = { idxs, total, done: 0, chunksWritten: 0, startedAt: Date.now(), dir, stream, current: null };
    idxs.forEach((i) => this.fileState.set(i, 'queued'));
    this.phase = 'receiving';
    this.paused = false;
    await seeder.send({ type: 'request', files: idxs });
    this.log('info', 'xfer', `Requested ${idxs.length} object(s) · ${dir ? 'streaming to folder' : stream ? 'streaming to Downloads' : 'buffering in memory'}`);
    this.updateWakeLock();
    this.changed();
  }

  private async abortDownload(reason: string) {
    const d = this.download;
    if (!d) return;
    this.download = null;
    if (d.current) {
      this.fileState.set(d.current.idx, 'failed');
      d.current.sink?.abort();
      await d.current.writable?.abort().catch(() => {});
    }
    d.idxs.forEach((i) => this.fileState.get(i) === 'queued' && this.fileState.set(i, 'queued'));
    if (this.phase === 'receiving') this.phase = 'ready';
    this.log('warn', 'xfer', `Download stopped: ${reason}`);
    this.updateWakeLock();
    this.changed();
  }

  // ================================================================ incoming frames
  async onControl(p: PeerConn, msg: Control) {
    switch (msg.type) {
      case 'hello':
        p.name = String(msg.name || '').slice(0, 60);
        break;
      case 'ping':
        p.send({ type: 'pong', t: msg.t });
        return;
      case 'pong':
        if (typeof msg.t === 'number') p.rtt = Math.max(0, performance.now() - msg.t);
        return;
      case 'text':
        this.log('msg', 'chat', `${p.label}: ${String(msg.body).slice(0, 500)}`);
        break;
      case 'manifest':
        if (this.role === 'guest') {
          this.applyManifest(msg);
          this.log('info', 'xfer', `Manifest received · ${this.manifest.length} object(s)`);
        }
        break;
      case 'request':
        if (this.role === 'seeder') this.startUpload(p, msg.files);
        break;
      case 'ack':
        if (p.upload && typeof msg.chunks === 'number') p.upload.chunksAcked = Math.max(p.upload.chunksAcked, msg.chunks);
        this.wake();
        return;
      case 'pause':
      case 'resume':
        if (p.upload) p.upload.remotePaused = msg.type === 'pause';
        this.log('info', 'xfer', `${p.label} ${msg.type}d`);
        break;
      case 'cancel':
        if (this.role === 'seeder' && p.upload) p.upload.cancel = true;
        if (this.role === 'guest') await this.abortDownload(msg.reason || 'cancelled by sender');
        break;
      case 'done':
        p.completed = true;
        this.log('ok', 'xfer', `${p.label} confirmed receipt · ${fmtBytes(msg.bytes)} verified`);
        break;
      case 'file-start':
        await this.onFileStart(msg.idx);
        return;
      case 'file-end':
        await this.onFileEnd(p, msg);
        return;
      case 'complete':
        await this.onComplete(p);
        return;
    }
    this.changed();
  }

  private async onFileStart(idx: number) {
    const d = this.download;
    const meta = this.manifest.find((f) => f.idx === idx);
    if (!d) return; // frames still queued when the download stopped
    if (!meta || !d.idxs.includes(idx) || d.current) return this.protocolError('unexpected file-start');
    let writable: FileSystemWritableFileStream | null = null;
    if (d.dir) {
      const parts = safePathParts(meta.path || meta.name);
      let dir = d.dir;
      for (const seg of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(seg, { create: true });
      writable = await (await dir.getFileHandle(parts[parts.length - 1]!, { create: true })).createWritable();
    }
    let sink: HeldSink | null = null;
    if (d.stream) {
      try {
        const name = safePathParts(meta.path || meta.name).join('_');
        sink = new HeldSink(await this.openStream({ name, size: meta.size, type: meta.type || 'application/octet-stream' }));
      } catch (e) {
        d.stream = false;
        this.log('warn', 'xfer', `Streaming unavailable (${(e as Error).message}) · buffering in memory`);
      }
    }
    if (this.download !== d) {
      // stopped while the file or sink was opening
      sink?.abort();
      await writable?.abort().catch(() => {});
      return;
    }
    d.current = { idx, expected: 0, received: 0, hasher: new ChunkHasher(), writable, parts: writable || sink ? null : [], sink };
    this.fileState.set(idx, 'active');
    this.changed();
  }

  async onChunk(p: PeerConn, file: number, chunk: number, data: Uint8Array) {
    const d = this.download;
    const cur = d?.current;
    if (!d) return; // frames still queued when the download stopped
    if (!cur || cur.idx !== file || cur.expected !== chunk) return this.protocolError('out-of-order chunk');
    const declared = this.manifest.find((f) => f.idx === file)?.size ?? 0;
    if (cur.received + data.length > declared) return this.protocolError('file larger than declared');
    if (cur.writable) await cur.writable.write(data as Uint8Array<ArrayBuffer>);
    else if (cur.sink) {
      try {
        await cur.sink.push(data);
      } catch (e) {
        if (this.download !== d) return; // already stopped; abortDownload aborted the sink
        const reason = (e as Error).message;
        p.send({ type: 'cancel', reason });
        return this.abortDownload(reason);
      }
    } else cur.parts!.push(data);
    await cur.hasher.add(data);
    cur.expected++;
    cur.received += data.length;
    d.done += data.length;
    d.chunksWritten++;
    if (d.chunksWritten % ACK_EVERY === 0) p.send({ type: 'ack', chunks: d.chunksWritten });
    this.changed();
  }

  private async onFileEnd(p: PeerConn, msg: Extract<Control, { type: 'file-end' }>) {
    const d = this.download;
    const cur = d?.current;
    const meta = this.manifest.find((f) => f.idx === msg.idx);
    if (!d) return;
    if (!cur || !meta || cur.idx !== msg.idx) return this.protocolError('unexpected file-end');
    const hash = await cur.hasher.digest();
    if (this.download !== d) return; // stopped meanwhile: abortDownload marked the file failed
    const ok = hash === msg.hash && cur.received === meta.size && (!meta.hash || meta.hash === hash);
    if (cur.writable) await cur.writable.close();
    else if (cur.sink) {
      if (!ok) cur.sink.abort();
      else {
        const failure = await cur.sink.finish().then(() => '', (e: Error) => e.message);
        if (this.download !== d) return;
        if (failure.startsWith('download stalled')) {
          // the service worker is gone, so the next files would fail the same way
          p.send({ type: 'cancel', reason: failure });
          return this.abortDownload(failure);
        }
        if (failure) {
          // only this file is lost (e.g. the browser blocked or cancelled it): the rest go on
          this.fileState.set(meta.idx, 'failed');
          this.log('err', 'xfer', `Not saved: ${meta.name} · ${failure}`);
          d.current = null;
          p.send({ type: 'ack', chunks: d.chunksWritten });
          this.changed();
          return;
        }
      }
    } else {
      const url = URL.createObjectURL(new Blob(cur.parts as BlobPart[], { type: meta.type || 'application/octet-stream' }));
      this.fileUrls.set(meta.idx, url);
      if (ok) this.saveUrl(url, safePathParts(meta.path || meta.name).join('_'));
    }
    meta.hash ??= msg.hash;
    this.fileState.set(meta.idx, ok ? 'verified' : 'mismatch');
    this.log(ok ? 'ok' : 'err', 'xfer', `${ok ? 'VERIFIED' : 'HASH_MISMATCH'} ${meta.name} · sha256/${hash.slice(0, 8)}`);
    d.current = null;
    p.send({ type: 'ack', chunks: d.chunksWritten });
    this.changed();
  }

  private async onComplete(p: PeerConn) {
    const d = this.download;
    if (!d) return;
    if (d.current) return this.protocolError('complete before file-end');
    this.download = null;
    this.phase = 'done';
    const secs = (Date.now() - d.startedAt) / 1000;
    this.log('ok', 'xfer', `Transfer complete · ${fmtBytes(d.done)} in ${secs.toFixed(1)}s`);
    p.send({ type: 'done', bytes: d.done });
    this.socket?.emit('reportTransfer', {
      bytes: d.done,
      files: d.idxs.length,
      mode: p.mode ?? 'direct',
      durationMs: Math.round(secs * 1000),
    });
    this.updateWakeLock();
    this.changed();
  }

  private protocolError(why: string) {
    this.log('err', 'xfer', `Protocol error: ${why}`);
    const p = [...this.peers.values()][0];
    p?.send({ type: 'cancel', reason: why });
    return this.abortDownload(why);
  }

  saveUrl(url: string, name: string) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ================================================================ seeder: uploads
  private async startUpload(p: PeerConn, idxs: unknown) {
    if (!Array.isArray(idxs) || p.upload?.active) return;
    const valid = [...new Set(idxs)].filter((i): i is number => Number.isInteger(i) && i >= 0 && i < this.files.length);
    if (!valid.length) return;
    const up: Upload = {
      idxs: valid,
      total: valid.reduce((s, i) => s + this.files[i]!.meta.size, 0),
      done: 0,
      chunksSent: 0,
      chunksAcked: 0,
      remotePaused: false,
      cancel: false,
      active: true,
      startedAt: Date.now(),
      currentIdx: -1,
    };
    p.upload = up;
    p.completed = false;
    this.focusedPeer ??= p.id;
    this.log('info', 'xfer', `${p.label} requested ${valid.length} object(s) · ${fmtBytes(up.total)}`);
    this.updateWakeLock();
    try {
      while (this.activeUploads >= this.settings.parallelUploads) {
        if (up.cancel || p.state !== 'connected') throw new Cancelled();
        await sleep(200);
      }
      this.activeUploads++;
      try {
        for (const idx of valid) {
          const lf = this.files[idx]!;
          up.currentIdx = idx;
          await p.sendFrame(encodeControl({ type: 'file-start', idx }));
          const hasher = new ChunkHasher();
          let chunkNo = 0;
          for (let off = 0; off < lf.file.size; off += READ_BLOCK) {
            const block = new Uint8Array(await lf.file.slice(off, Math.min(lf.file.size, off + READ_BLOCK)).arrayBuffer());
            for (let o = 0; o < block.length; o += CHUNK) {
              const data = block.subarray(o, o + CHUNK);
              await this.gate(p, up, data.length);
              await hasher.add(data);
              await p.sendFrame(encodeChunk(idx, chunkNo++, data));
              up.chunksSent++;
              up.done += data.length;
            }
          }
          const hash = await hasher.digest();
          lf.meta.hash ??= hash;
          await p.sendFrame(encodeControl({ type: 'file-end', idx, hash, chunks: chunkNo }));
        }
        await p.sendFrame(encodeControl({ type: 'complete' }));
        this.log('ok', 'xfer', `Stream to ${p.label} finished · ${fmtBytes(up.total)}`);
      } finally {
        this.activeUploads--;
      }
    } catch (err) {
      if (err instanceof Cancelled) this.log('warn', 'xfer', `Stream to ${p.label} cancelled`);
      else this.log('err', 'xfer', `Stream to ${p.label} failed: ${(err as Error).message}`);
    } finally {
      up.active = false;
      this.updateWakeLock();
      this.changed();
    }
  }

  /** Flow control: pause, cancellation, ack window, socket buffer and optional bandwidth cap. */
  private async gate(p: PeerConn, up: Upload, bytes: number) {
    for (;;) {
      if (up.cancel || p.state !== 'connected') throw new Cancelled();
      if (this.paused || up.remotePaused) {
        await sleep(150);
        continue;
      }
      const window = p.mode === 'relay' ? WINDOW_RELAY : WINDOW_DIRECT;
      if (up.chunksSent - up.chunksAcked >= window || p.buffered() > MAX_BUFFERED) {
        // Woken by an ack or the channel draining, not by polling: background tabs throttle
        // timers to ~1/s, which used to cap transfers at a few MB/s when the sender switched tabs.
        await this.nap(1000);
        continue;
      }
      const userCap = this.settings.uploadCapMBs * 1e6;
      const relayCap = p.mode === 'relay' && this.config?.relayMBps ? this.config.relayMBps * 0.8e6 : 0;
      const cap = userCap && relayCap ? Math.min(userCap, relayCap) : userCap || relayCap;
      if (cap > 0) {
        const now = performance.now();
        this.capTokens = Math.min(cap, this.capTokens + ((now - this.capLast) / 1000) * cap);
        this.capLast = now;
        if (this.capTokens < bytes) {
          await sleep(10);
          continue;
        }
        this.capTokens -= bytes;
      }
      return;
    }
  }

  private wakers = new Set<() => void>();
  /** Wait until wake() or the timeout, whichever comes first. */
  private nap(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.wakers.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      this.wakers.add(done);
    });
  }
  wake() {
    for (const f of [...this.wakers]) f();
  }

  // ================================================================ controls
  setPaused(on: boolean) {
    this.paused = on;
    if (this.role === 'guest') this.peers.forEach((p) => p.send({ type: on ? 'pause' : 'resume' }));
    this.log('info', 'xfer', on ? 'Stream paused' : 'Stream resumed');
  }

  cancelAll() {
    if (this.role === 'guest') {
      this.peers.forEach((p) => p.send({ type: 'cancel', reason: 'cancelled by receiver' }));
      this.abortDownload('cancelled');
    } else {
      this.peers.forEach((p) => {
        if (p.upload?.active) {
          p.upload.cancel = true;
          p.send({ type: 'cancel', reason: 'cancelled by sender' });
        }
      });
    }
    this.paused = false;
    this.changed();
  }

  say(text: string) {
    const body = text.trim().slice(0, 500);
    if (!body) return;
    let n = 0;
    this.peers.forEach((p) => p.state === 'connected' && (p.send({ type: 'text', body }), n++));
    this.log('msg', 'chat', `you → ${n} peer(s): ${body}`);
  }

  /** Console commands for the SYSTEM_LOG_STREAM prompt. */
  exec(line: string) {
    const [cmd = '', ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(' ');
    const find = (prefix: string) =>
      [...this.peers.values()].find((p) => p.id.toLowerCase().startsWith(prefix.replace(/^#/, '').toLowerCase()) || p.name === prefix);
    this.log('info', 'sys', `$ ${line}`);
    switch (cmd.toLowerCase()) {
      case 'help':
        this.log('info', 'sys', 'help · peers · say <text> · pause · resume · cancel · kick <id> · relay <id> · ping · whoami · clear');
        break;
      case 'peers':
        if (!this.peers.size) this.log('info', 'sys', 'no peers');
        this.peers.forEach((p) =>
          this.log('info', 'sys', `${shortId(p.id)} ${p.name || '-'} ${p.mode ?? 'negotiating'} rtt=${p.rtt?.toFixed(0) ?? '?'}ms ip=${p.ip ?? '?'}`),
        );
        break;
      case 'say':
        this.say(arg);
        break;
      case 'pause':
      case 'resume':
        this.setPaused(cmd === 'pause');
        break;
      case 'cancel':
        this.cancelAll();
        break;
      case 'kick': {
        const p = find(arg);
        if (p && this.role === 'seeder') this.kick(p.id);
        else this.log('err', 'sys', 'no such peer (or you are not the seeder)');
        break;
      }
      case 'relay': {
        const p = find(arg);
        if (p && this.role === 'seeder') p.useRelay(true);
        else this.log('err', 'sys', 'no such peer (or you are not the seeder)');
        break;
      }
      case 'ping':
        this.pingPeers();
        break;
      case 'whoami':
        this.log('info', 'sys', `node ${shortId(this.nodeId)} · ${this.role} · room ${this.roomCode ?? '-'} · store ${this.config?.storage ?? '?'}`);
        break;
      case 'clear':
        this.logs = [];
        this.changed();
        break;
      default:
        this.log('err', 'sys', `unknown command "${cmd}" · try help`);
    }
  }

  exportLog() {
    const text = this.logs
      .map((l) => `${new Date(l.t).toISOString()} ${l.level.toUpperCase().padEnd(4)} [${l.cat}] ${l.text}`)
      .join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    this.saveUrl(url, `peerdrop-${this.roomCode ?? 'node'}-${Date.now()}.log`);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ================================================================ telemetry
  private pingPeers() {
    this.peers.forEach((p) => p.state === 'connected' && p.send({ type: 'ping', t: performance.now() }));
  }

  private sampleRates() {
    let total = 0;
    this.peers.forEach((p) => {
      const bytes = p.bytesIn + p.bytesOut;
      p.rate = bytes - p.lastBytes;
      p.lastBytes = bytes;
      p.rateHistory = [...p.rateHistory.slice(-(HISTORY_LEN - 1)), p.rate];
      total += p.rate;
    });
    this.throughput = [...this.throughput.slice(1), total];
    this.peakRate = Math.max(this.peakRate * 0.995, total);
    this.changed();
  }

  get currentRate() {
    return this.throughput[this.throughput.length - 1] ?? 0;
  }

  /** Aggregate progress: guest download, or the sum of every seeder upload. */
  get progress() {
    if (this.role === 'guest') {
      const d = this.download;
      if (d) return { done: d.done, total: d.total, active: true, startedAt: d.startedAt };
      if (this.phase === 'done') {
        const total = this.manifest.filter((f) => this.fileState.get(f.idx) === 'verified').reduce((s, f) => s + f.size, 0);
        return { done: total, total, active: false, startedAt: 0 };
      }
      return { done: 0, total: 0, active: false, startedAt: 0 };
    }
    let done = 0;
    let total = 0;
    let active = false;
    let startedAt = Infinity;
    this.peers.forEach((p) => {
      if (!p.upload) return;
      done += p.upload.done;
      total += p.upload.total;
      active ||= p.upload.active;
      startedAt = Math.min(startedAt, p.upload.startedAt);
    });
    return { done, total, active, startedAt: Number.isFinite(startedAt) ? startedAt : 0 };
  }

  /** 0-100 score from link state and round-trip time; null with no peers. */
  get networkHealth(): number | null {
    const peers = [...this.peers.values()];
    if (!peers.length) return this.socketState === 'online' ? 100 : 0;
    const score = peers.reduce((s, p) => {
      if (p.state !== 'connected') return s;
      const rtt = p.rtt ?? 150;
      return s + Math.max(0.4, Math.min(1, 1 - (rtt - 40) / 1500)) * (p.mode === 'relay' ? 0.9 : 1);
    }, 0);
    return (score / peers.length) * 100;
  }

  get uptimeRatio() {
    const live = this.lastOnlineAt ? Date.now() - this.lastOnlineAt : 0;
    const elapsed = Date.now() - this.startedAt;
    return elapsed > 0 ? Math.min(1, (this.onlineMs + live) / elapsed) : 0;
  }

  /** Fraction done + fraction in flight for the chunk map of the focused stream. */
  chunkMap(): { done: number; inflight: number; label: string } {
    if (this.role === 'guest') {
      const d = this.download;
      if (!d) return { done: this.phase === 'done' ? 1 : 0, inflight: 0, label: 'LOCAL_BUFFER' };
      return { done: d.total ? d.done / d.total : 0, inflight: d.total ? Math.min(1, (WINDOW_DIRECT * CHUNK) / d.total) / 4 : 0, label: 'LOCAL_BUFFER' };
    }
    const p = (this.focusedPeer && this.peers.get(this.focusedPeer)) || [...this.peers.values()].find((x) => x.upload);
    if (!p?.upload) return { done: 0, inflight: 0, label: 'NO_ACTIVE_STREAM' };
    const u = p.upload;
    const inflight = u.total ? ((u.chunksSent - u.chunksAcked) * CHUNK) / u.total : 0;
    return { done: u.total ? Math.min(1, u.done / u.total) - inflight : 0, inflight, label: `STREAM_${shortId(p.id).toUpperCase()}` };
  }

  private async updateWakeLock() {
    const busy = !!this.download || [...this.peers.values()].some((p) => p.upload?.active);
    try {
      if (busy && !this.wakeLock && 'wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
      } else if (!busy && this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {
      /* wake lock is optional */
    }
  }
}

// Kept on globalThis so dev hot-reloads reuse the live engine (sockets, peers) instead of orphaning it.
const g = globalThis as typeof globalThis & { __peerDropEngine?: PeerDropEngine };
export function getEngine() {
  g.__peerDropEngine ??= new PeerDropEngine();
  return g.__peerDropEngine;
}
