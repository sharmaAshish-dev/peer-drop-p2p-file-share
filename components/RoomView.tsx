'use client';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { AnimatePresence, Reorder, motion, useDragControls } from 'motion/react';
import { bytesParts, fmtBytes, INTERNET_WARNING, routeLabel, routeOf, shortHash } from '@/lib/protocol';
import type { PeerDropEngine, LocalFile } from '@/lib/engine';
import { LogStream } from './LogStream';
import { AnimatedNumber, Btn, Icon, Label, LiveDot, Panel, ProgressBar, Sparkline, Split, Toggle, spring, useEngine } from './ui';

export function protocolLabel(e: PeerDropEngine) {
  const modes = new Set([...e.peers.values()].map((p) => p.mode).filter(Boolean));
  if (modes.size === 2) return 'MIXED / P2P+WSS';
  if (modes.has('direct')) return 'WEBRTC / UDP';
  if (modes.has('relay')) return 'RELAY / WSS';
  return e.roomCode ? 'STANDBY' : 'IDLE';
}

export function filesFromInput(ev: ChangeEvent<HTMLInputElement>) {
  const list = Array.from(ev.target.files ?? []).map((file) => ({ file, path: file.webkitRelativePath || file.name }));
  ev.target.value = '';
  return list;
}

// ------------------------------------------------------------------ session header
export function SessionHeader({ onInvite }: { onInvite: () => void }) {
  const e = useEngine();
  const code = e.roomCode ? `${e.roomCode.slice(0, 3)}-${e.roomCode.slice(3)}`.toUpperCase() : null;
  return (
    <Panel className="k-session">
      <Label>ACTIVE_SESSION_IDENTIFIER</Label>
      <AnimatePresence mode="wait">
        <motion.div key={code ?? 'none'} className="k-session-code" initial={{ opacity: 0, y: 6, filter: 'blur(4px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: -6 }}>
          {code ?? 'NO_ACTIVE_SESSION'}
        </motion.div>
      </AnimatePresence>
      <div className="k-tiles">
        <div className="k-tile">
          <Label>PROTOCOL</Label>
          <div className="k-tile-v">{protocolLabel(e)}</div>
        </div>
        <div className="k-tile">
          <Label>ENCRYPTION</Label>
          <div className="k-tile-v">AES-256-GCM</div>
        </div>
      </div>
      {e.shareLink && (
        <Btn onClick={onInvite} className="k-invite">
          <Icon.UserPlus /> INVITE PEER
        </Btn>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ manifest table
interface Row {
  idx: number;
  name: string;
  path: string;
  size: number;
  hash: string | null;
  note?: string;
  progress?: number;
  status?: 'queued' | 'active' | 'verified' | 'mismatch' | 'failed';
  savable?: boolean;
}

function ManifestTable({
  rows,
  title,
  selectable,
  selected,
  onToggle,
  onRemove,
  onSave,
  dragOut,
}: {
  rows: Row[];
  title: string;
  selectable?: boolean;
  selected?: Set<number>;
  onToggle?: (idx: number) => void;
  onRemove?: (idx: number) => void;
  onSave?: (idx: number) => void;
  /** Returns `mime:name:url` for HTML5 DownloadURL drag-out (Chromium), or null when not draggable. */
  dragOut?: (idx: number) => string | null;
}) {
  return (
    <div className="k-manifest">
      <div className="k-manifest-head">
        <span className="k-row gap-s">
          <Icon.Folder size={14} /> {title}
        </span>
        <span>
          <AnimatedNumber value={rows.length} /> OBJECTS
        </span>
      </div>
      <div className="k-manifest-cols">
        <span>FILENAME</span>
        <span>HASH_SHA256</span>
      </div>
      <motion.ul className="k-manifest-rows" layout>
        <AnimatePresence initial={false}>
          {rows.map((r) => (
            <motion.li
              key={`${r.idx}-${r.name}`}
              layout
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0, x: 40 }}
              transition={spring}
              className={`k-manifest-row ${r.status ? `st-${r.status}` : ''} ${selectable && !selected?.has(r.idx) ? 'unselected' : ''}`}
            >
              <div
                className={`k-manifest-main ${dragOut?.(r.idx) ? 'drag-out' : ''}`}
                onClick={() => selectable && onToggle?.(r.idx)}
                draggable={!!dragOut?.(r.idx)}
                title={dragOut?.(r.idx) ? 'Drag to your desktop or a folder to save' : undefined}
                onDragStart={(ev) => {
                  const d = dragOut?.(r.idx);
                  if (!d) return;
                  ev.dataTransfer.setData('DownloadURL', d);
                  ev.dataTransfer.effectAllowed = 'copy';
                }}
              >
                {selectable && (
                  <span className={`k-check ${selected?.has(r.idx) ? 'on' : ''}`} aria-hidden>
                    {selected?.has(r.idx) && <Icon.Check size={12} />}
                  </span>
                )}
                <div className="k-manifest-name">
                  <strong title={r.path}>{r.name}</strong>
                  <small>
                    {fmtBytes(r.size)}
                    {r.path !== r.name && ` · ${r.path.split('/').slice(0, -1).join('/')}/`}
                    {r.note && ` · ${r.note}`}
                  </small>
                </div>
                <span className="k-hash">{shortHash(r.hash)}</span>
                {r.status === 'verified' && <Icon.Check size={14} className="k-ok" />}
                {r.status === 'mismatch' && <Icon.X size={14} className="k-bad" />}
                {onSave && r.status === 'verified' && r.savable !== false && (
                  <button className="k-icon-btn" aria-label={`Save ${r.name}`} onClick={(ev) => (ev.stopPropagation(), onSave(r.idx))}>
                    <Icon.Download size={14} />
                  </button>
                )}
                {onRemove && (
                  <button className="k-icon-btn" aria-label={`Remove ${r.name}`} onClick={(ev) => (ev.stopPropagation(), onRemove(r.idx))}>
                    <Icon.X size={14} />
                  </button>
                )}
              </div>
              {r.progress !== undefined && r.progress < 1 && <ProgressBar value={r.progress} thin />}
            </motion.li>
          ))}
        </AnimatePresence>
      </motion.ul>
    </div>
  );
}

// ------------------------------------------------------------------ staged list (drag to reorder)
const fileKeys = new WeakMap<File, number>();
let nextFileKey = 0;
const keyOf = (f: File) => {
  if (!fileKeys.has(f)) fileKeys.set(f, ++nextFileKey);
  return fileKeys.get(f)!;
};

function StagedItem({ lf, count }: { lf: LocalFile; count: number }) {
  const e = useEngine();
  const controls = useDragControls();
  const { meta } = lf;
  const note = lf.hashing !== null ? ` · hashing ${Math.floor((lf.hashing / Math.max(1, meta.size)) * 100)}%` : '';
  return (
    <Reorder.Item
      value={lf}
      dragListener={false}
      dragControls={controls}
      className="k-manifest-row k-reorder-row"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, x: 40 }}
      whileDrag={{ scale: 1.02, boxShadow: '0 12px 28px -12px rgba(9,9,11,0.35)', zIndex: 2 }}
      transition={spring}
    >
      <div className="k-manifest-main">
        <span
          className="k-grip"
          onPointerDown={(ev) => controls.start(ev)}
          aria-hidden
          title="Drag to reorder"
        >
          <Icon.Grip size={16} />
        </span>
        <span className="k-order">{meta.idx + 1}</span>
        <div className="k-manifest-name">
          <strong title={meta.path}>{meta.name}</strong>
          <small>
            {fmtBytes(meta.size)}
            {meta.path !== meta.name && ` · ${meta.path.split('/').slice(0, -1).join('/')}/`}
            {note}
          </small>
        </div>
        <span className="k-hash">{shortHash(meta.hash)}</span>
        <span className="k-move">
          <button className="k-icon-btn" aria-label={`Move ${meta.name} up`} disabled={meta.idx === 0} onClick={() => e.moveFile(meta.idx, -1)}>
            <Icon.ChevronUp size={14} />
          </button>
          <button className="k-icon-btn" aria-label={`Move ${meta.name} down`} disabled={meta.idx === count - 1} onClick={() => e.moveFile(meta.idx, 1)}>
            <Icon.ChevronDown size={14} />
          </button>
        </span>
        <button className="k-icon-btn" aria-label={`Remove ${meta.name}`} onClick={() => e.removeFile(meta.idx)}>
          <Icon.X size={14} />
        </button>
      </div>
    </Reorder.Item>
  );
}

function StagedList() {
  const e = useEngine();
  return (
    <div className="k-manifest">
      <div className="k-manifest-head">
        <span className="k-row gap-s">
          <Icon.Folder size={14} /> STAGED_MANIFEST
        </span>
        <span>
          <AnimatedNumber value={e.files.length} /> OBJECTS
        </span>
      </div>
      <div className="k-manifest-cols">
        <span>DRAG TO SET TRANSFER ORDER</span>
        <span>HASH_SHA256</span>
      </div>
      <Reorder.Group as="ul" axis="y" values={e.files} onReorder={(order) => e.setOrder(order)} className="k-manifest-rows">
        <AnimatePresence initial={false}>
          {e.files.map((lf) => (
            <StagedItem key={keyOf(lf.file)} lf={lf} count={e.files.length} />
          ))}
        </AnimatePresence>
      </Reorder.Group>
    </div>
  );
}

// ------------------------------------------------------------------ aggregate rate + telemetry
function AggregateRate() {
  const e = useEngine();
  const [v, u] = bytesParts(e.currentRate);
  const prog = e.progress;
  return (
    <div className="k-aggregate">
      <div className="k-row-between">
        <Label>AGGREGATE_TRANSFER_RATE</Label>
        <span className="k-mono k-accent">
          {v} {u}/s
        </span>
      </div>
      <div className="k-row gap">
        <div className="grow">
          <ProgressBar value={prog.total ? prog.done / prog.total : 0} />
        </div>
        <button className="k-square-btn" aria-label={e.paused ? 'Resume' : 'Pause'} onClick={() => e.setPaused(!e.paused)} disabled={!prog.active}>
          {e.paused ? <Icon.Play size={14} /> : <Icon.Pause size={14} />}
        </button>
      </div>
    </div>
  );
}

export function PeerTelemetry() {
  const e = useEngine();
  const peers = [...e.peers.values()];
  return (
    <Panel dark className="k-telemetry">
      <div className="k-row-between k-telemetry-head">
        <span>PEER_TELEMETRY</span>
        <LiveDot tone={e.socketState === 'online' ? 'primary' : 'danger'} />
      </div>
      <ul>
        <AnimatePresence initial={false}>
          {peers.map((p) => (
            <motion.li key={p.id} layout initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }} className="k-tel-row">
              <span className="k-tel-icon">
                <Icon.Router size={16} />
              </span>
              <div className="grow">
                <div>{p.name || `Peer_${p.id.slice(0, 4)}`}</div>
                <small>
                  {p.mode === 'relay' ? 'Relay: WSS' : p.mode === 'direct' ? routeLabel(routeOf(p.candidateType, p.ip)) : 'Negotiating…'}
                </small>
                {p.mode === 'direct' && routeOf(p.candidateType, p.ip) === 'internet' && <small className="k-warn">{INTERNET_WARNING}</small>}
              </div>
              <div className="k-tel-lat">
                <strong>{p.rtt !== null ? `${Math.round(p.rtt)}ms` : '—'}</strong>
                <small>LATENCY</small>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
        <li className="k-tel-row">
          <span className="k-tel-icon">
            <Icon.Monitor size={16} />
          </span>
          <div className="grow">
            <div>{e.settings.displayName || 'Localhost'}</div>
            <small>{e.role === 'seeder' ? 'Master · seeder' : 'Receiver'}</small>
          </div>
          <div className="k-tel-lat">
            <strong>0ms</strong>
            <small>LOCAL</small>
          </div>
        </li>
      </ul>
      <Sparkline data={e.throughput} height={64} className="k-tel-spark" />
    </Panel>
  );
}

function RecentSessions() {
  const e = useEngine();
  if (!e.history.length) return null;
  return (
    <Panel>
      <div className="k-row-between">
        <Label>RECENT_SESSIONS · {e.config?.storage === 'firestore' ? 'FIRESTORE' : 'MEMORY'}</Label>
        <button className="k-link" onClick={() => e.refreshHistory()}>
          REFRESH
        </button>
      </div>
      <ul className="k-history">
        {e.history.slice(0, 6).map((h, i) => (
          <motion.li key={h.roomCode} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
            <span className="k-mono">{h.roomCode.toUpperCase()}</span>
            <small>
              {new Date(h.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} · {h.fileCount} obj · {fmtBytes(h.totalBytes)} · served{' '}
              {h.completedTransfers}
            </small>
            <span className={`k-tag tag-${h.status}`}>{h.status.toUpperCase()}</span>
          </motion.li>
        ))}
      </ul>
    </Panel>
  );
}

// ------------------------------------------------------------------ seeder
function SeederRoom({ onInvite }: { onInvite: () => void }) {
  const e = useEngine();
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const rows: Row[] = e.files.map((f) => ({
    ...f.meta,
    note: f.hashing !== null ? `hashing ${Math.floor((f.hashing / Math.max(1, f.meta.size)) * 100)}%` : undefined,
  }));
  const open = !!e.roomCode;

  return (
    <Split
      main={
        <>
      <SessionHeader onInvite={onInvite} />

      <input ref={fileRef} type="file" multiple hidden onChange={(ev) => e.addFiles(filesFromInput(ev))} />
      <input ref={dirRef} type="file" hidden onChange={(ev) => e.addFiles(filesFromInput(ev))} {...{ webkitdirectory: '' }} />

      <motion.div
        className={`k-drop ${e.files.length ? 'compact' : ''}`}
        layout
        whileHover={{ borderColor: 'var(--primary)' }}
        onClick={() => fileRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(ev) => ev.key === 'Enter' && fileRef.current?.click()}
      >
        <motion.span className="k-drop-icon" animate={{ y: [0, -4, 0] }} transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}>
          <Icon.Upload size={e.files.length ? 18 : 28} />
        </motion.span>
        <div>
          <strong>{e.files.length ? 'ADD MORE OBJECTS' : 'DROP FILES OR FOLDERS'}</strong>
          <small>Drop, paste (⌘V) or click to browse · any size · nothing stored on a server</small>
        </div>
        <button
          className="k-link"
          onClick={(ev) => {
            ev.stopPropagation();
            dirRef.current?.click();
          }}
        >
          + FOLDER
        </button>
      </motion.div>

      {e.files.length > 0 && (
        open ? <ManifestTable rows={rows} title={`SESSION_MANIFEST_${e.roomCode!.slice(0, 2).toUpperCase()}`} /> : <StagedList />
      )}

      <AnimatePresence initial={false}>
        {!open && e.files.length > 0 && (
          <motion.form
            className="k-panel k-compose"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            onSubmit={(ev: FormEvent) => {
              ev.preventDefault();
              e.openSession();
            }}
          >
            <Label>MESSAGE (OPTIONAL · ENCRYPTED)</Label>
            {/* Uncontrolled: the engine is mutable state, so a controlled value would be reset by React on each keystroke. */}
            <textarea defaultValue={e.message} maxLength={2000} rows={2} placeholder="Here are the files we discussed…" onChange={(ev) => (e.message = ev.target.value)} />
            <Label>PASSWORD (OPTIONAL)</Label>
            <div className="k-input-icon">
              <Icon.Lock size={14} />
              <input type="password" defaultValue={e.password} autoComplete="new-password" placeholder="Require a password in addition to the link" onChange={(ev) => (e.password = ev.target.value)} />
            </div>
            <Btn type="submit" disabled={e.opening || e.socketState !== 'online'} className="k-wide">
              {e.opening ? 'MINTING KEYS…' : (
                <>
                  <Icon.Bolt /> OPEN SESSION · {fmtBytes(e.totalBytes)}
                </>
              )}
            </Btn>
          </motion.form>
        )}
      </AnimatePresence>

      {open && (
        <Panel>
          <AggregateRate />
          <div className="k-row gap k-mt">
            <Btn variant="outline" onClick={onInvite} className="grow">
              <Icon.Share /> SHARE LINK
            </Btn>
            <Btn variant="danger" onClick={() => e.closeSession()}>
              CLOSE
            </Btn>
          </div>
        </Panel>
      )}

        </>
      }
      side={
        <>
      <PeerTelemetry />
      <RecentSessions />
      <LogStream />
        </>
      }
    />
  );
}

// ------------------------------------------------------------------ guest
function PasswordGate() {
  const e = useEngine();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Panel className="k-gate">
      <motion.div className="k-gate-icon" animate={e.passwordError ? { x: [0, -8, 8, -5, 5, 0] } : {}} transition={{ duration: 0.4 }} key={e.passwordError}>
        <Icon.Lock size={28} />
      </motion.div>
      <h2>Protected transfer</h2>
      <p className="k-hint">The sender added a password. It never leaves this device: it is combined with the link key to decrypt locally.</p>
      <form
        onSubmit={async (ev) => {
          ev.preventDefault();
          setBusy(true);
          await e.submitPassword(pw);
          setBusy(false);
        }}
        className="k-stack-s"
      >
        <input type="password" autoFocus value={pw} onChange={(ev) => setPw(ev.target.value)} placeholder="Password" aria-label="Password" />
        {e.passwordError && <div className="k-error">{e.passwordError}</div>}
        <Btn type="submit" disabled={!pw || busy} className="k-wide">
          {busy ? 'DERIVING KEY…' : 'UNLOCK'}
        </Btn>
      </form>
    </Panel>
  );
}

function Negotiating() {
  return (
    <Panel className="k-gate">
      <div className="k-orbit" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span key={i} animate={{ rotate: 360 }} transition={{ duration: 2.2 + i * 0.8, repeat: Infinity, ease: 'linear' }}>
            <i />
          </motion.span>
        ))}
        <Icon.Logo size={22} />
      </div>
      <h2>NEGOTIATING_LINK</h2>
      <p className="k-hint">Finding a direct peer-to-peer route to the sender. Falls back to an end-to-end encrypted relay if your networks block it.</p>
    </Panel>
  );
}

function GuestRoom({ onInvite }: { onInvite: () => void }) {
  const e = useEngine();
  const [canPick, setCanPick] = useState(false);
  useEffect(() => setCanPick('showDirectoryPicker' in window), []);

  if (e.phase === 'password') return <PasswordGate />;
  if (e.phase === 'error' || (e.phase === 'closed' && !e.manifest.length)) {
    return (
      <Panel className="k-gate">
        <div className="k-gate-icon bad">
          <Icon.X size={28} />
        </div>
        <h2>{e.phase === 'closed' ? 'Session ended' : 'Link unavailable'}</h2>
        <p className="k-hint">{e.guestError || 'The sender may have closed their tab.'} PeerDrop is peer-to-peer: the sender must keep the page open.</p>
        <Btn variant="outline" onClick={() => location.reload()}>
          RETRY
        </Btn>
      </Panel>
    );
  }
  if (e.phase === 'connecting' && !e.manifest.length) return <Negotiating />;

  const d = e.download;
  const rows: Row[] = e.manifest.map((f) => {
    const st = e.fileState.get(f.idx);
    const cur = d?.current?.idx === f.idx ? d.current : null;
    return { ...f, status: st, savable: e.fileUrls.has(f.idx), progress: cur ? cur.received / Math.max(1, f.size) : st === 'active' ? 0 : undefined };
  });
  const selectedBytes = e.manifest.filter((f) => e.selection.has(f.idx)).reduce((s, f) => s + f.size, 0);
  const seeder = [...e.peers.values()][0];
  const ready = seeder?.state === 'connected';

  return (
    <Split
      main={
        <>
      <SessionHeader onInvite={onInvite} />
      <AnimatePresence>
        {e.phase === 'closed' && (
          <motion.div className="k-banner" role="alert" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <Icon.X size={14} /> {e.guestError || 'Session ended.'} Files already saved are kept.
          </motion.div>
        )}
      </AnimatePresence>
      {(e.remoteSender || e.remoteMessage) && (
        <Panel className="k-note">
          <Label>{e.remoteSender ? `FROM · ${e.remoteSender}` : 'MESSAGE'}</Label>
          {e.remoteMessage && <p>{e.remoteMessage}</p>}
        </Panel>
      )}
      <ManifestTable
        rows={rows}
        title="INCOMING_MANIFEST"
        selectable={!d}
        selected={e.selection}
        onToggle={(i) => e.toggleSelect(i)}
        onSave={(i) => {
          const url = e.fileUrls.get(i);
          const f = e.manifest.find((x) => x.idx === i);
          if (url && f) e.saveUrl(url, f.name);
        }}
        dragOut={(i) => {
          const url = e.fileUrls.get(i);
          const f = e.manifest.find((x) => x.idx === i);
          if (!url || !f || e.fileState.get(i) !== 'verified') return null;
          return `${f.type || 'application/octet-stream'}:${f.name.replace(/[:\\/]/g, '_')}:${url}`;
        }}
      />
      <Panel>
        {!d && e.phase !== 'done' && (
          <>
            <div className="k-row-between">
              <button className="k-link" onClick={() => e.selectAll(e.selection.size !== e.manifest.length)}>
                {e.selection.size === e.manifest.length ? 'SELECT NONE' : 'SELECT ALL'}
              </button>
              <span className="k-mono k-dim">
                {e.selection.size}/{e.manifest.length} · {fmtBytes(selectedBytes)}
              </span>
            </div>
            {canPick && (
              <div className="k-setting compact">
                <div>
                  <strong>Stream to a folder</strong>
                  <small>Writes straight to disk: no memory limit</small>
                </div>
                <Toggle on={e.settings.saveToFolder} onChange={(v) => e.updateSettings({ saveToFolder: v })} label="Stream to a folder" />
              </div>
            )}
            <Btn onClick={() => e.startDownload()} disabled={!ready || !e.selection.size} className="k-wide">
              <Icon.Download /> {ready ? `RECEIVE ${e.selection.size} OBJECT${e.selection.size === 1 ? '' : 'S'}` : 'WAITING FOR LINK…'}
            </Btn>
          </>
        )}
        {(d || e.phase === 'done') && <AggregateRate />}
        {e.phase === 'done' && (
          <motion.div className="k-done" initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={spring}>
            <Icon.Check size={18} /> ALL OBJECTS VERIFIED
          </motion.div>
        )}
      </Panel>
        </>
      }
      side={
        <>
      <PeerTelemetry />
      <LogStream />
        </>
      }
    />
  );
}

export function RoomView({ onInvite }: { onInvite: () => void }) {
  const e = useEngine();
  return e.role === 'seeder' ? <SeederRoom onInvite={onInvite} /> : <GuestRoom onInvite={onInvite} />;
}
