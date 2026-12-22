'use client';
import { AnimatePresence, motion } from 'motion/react';
import { bytesParts, fmtDuration, routeLabel, routeOf } from '@/lib/protocol';
import { AnimatedNumber, Btn, Label, Panel, ProgressBar, Split, spring, useEngine } from './ui';

const nodeName = (id: string) => `NODE_0x${id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase()}`;

export function TransferView() {
  const e = useEngine();
  const prog = e.progress;
  const frac = prog.total ? prog.done / prog.total : e.role === 'guest' && e.phase === 'done' ? 1 : 0;
  const recent = e.throughput.slice(-5);
  const avg = recent.reduce((s, v) => s + v, 0) / recent.length;
  const eta = prog.active && avg > 0 ? (prog.total - prog.done) / avg : NaN;
  const health = e.networkHealth ?? 0;
  const status = prog.active ? (e.paused ? 'PAUSED' : 'ACTIVE_SYNC') : frac >= 1 ? 'COMPLETE' : 'IDLE';
  const stability = !prog.active ? (frac >= 1 ? 'DONE' : 'IDLE') : health >= 80 ? 'STABLE' : health >= 55 ? 'DEGRADED' : 'UNSTABLE';
  const [rv, ru] = bytesParts(e.currentRate);
  const [dv, du] = bytesParts(prog.done);
  const totalLabel = bytesParts(prog.total).join(' ');
  const peers = [...e.peers.values()];
  const uptime = fmtDuration((Date.now() - e.startedAt) / 1000);

  return (
    <Split
      main={
        <>
      <Panel className="k-stream-head">
        <Label className={`k-status st-${status.toLowerCase()}`}>SYSTEM.STATUS: {status}</Label>
        <h2>LIVE DATA STREAM</h2>
        <div className="k-row gap">
          <Btn variant="outline" onClick={() => e.setPaused(!e.paused)} disabled={!prog.active}>
            {e.paused ? 'RESUME' : 'PAUSE'}
          </Btn>
          <Btn variant="danger" onClick={() => e.cancelAll()} disabled={!prog.active}>
            CANCEL
          </Btn>
        </div>
      </Panel>

      <Panel className="k-metrics">
        <div className="k-metric k-global">
          <div className="k-row-between">
            <Label>GLOBAL_PROGRESS</Label>
            <Label className={`k-stab st-${stability.toLowerCase()}`}>{stability}</Label>
          </div>
          <div className="k-big">
            <AnimatedNumber value={frac * 100} format={(v) => v.toFixed(1)} />
            <span className="k-big-unit">%</span>
          </div>
          <ProgressBar value={frac} thin />
          <div className="k-row-between k-mono k-xs k-dim">
            <span>
              {dv} {du} {e.role === 'guest' ? 'RECEIVED' : 'SENT'}
            </span>
            <span>{totalLabel}</span>
          </div>
        </div>
        <div className="k-metric">
          <Label>TRANSFER_SPEED</Label>
          <div className="k-mid">
            <AnimatedNumber value={Number(rv)} format={(v) => v.toFixed(1)} /> <small>{ru}/s</small>
          </div>
        </div>
        <div className="k-metric">
          <Label>TIME_REMAINING</Label>
          <div className="k-mid">
            {fmtDuration(eta)} <small>EST</small>
          </div>
        </div>
        <div className="k-metric">
          <Label>{e.role === 'guest' ? 'DATA_RECEIVED' : 'DATA_SENT'}</Label>
          <div className="k-mid k-accent">
            {dv} <small>{du} / {totalLabel}</small>
          </div>
        </div>
        <div className="k-metric shaded">
          <Label>ACTIVE_PEER_NODES</Label>
          <div className="k-row gap-s k-mid">
            <AnimatedNumber value={peers.filter((p) => p.state === 'connected').length} />
            <span className="k-node-pips">
              {peers.slice(0, 8).map((p) => (
                <motion.i key={p.id} layout initial={{ scale: 0 }} animate={{ scale: 1 }} className={p.mode === 'relay' ? 'relay' : p.state === 'connected' ? 'on' : ''} />
              ))}
              {peers.length > 8 && <em>+{peers.length - 8}</em>}
            </span>
          </div>
        </div>
      </Panel>

        </>
      }
      side={
        <>
      <div className="k-row-between k-section-title">
        <Label>SWARM_MANIFEST.LOG</Label>
        <Label>UPTIME: {uptime}</Label>
      </div>
      <motion.div layout className="k-stack-s">
        <AnimatePresence initial={false}>
          {peers.map((p) => {
            const pf = e.role === 'guest' ? (prog.total ? prog.done / prog.total : 0) : p.upload?.total ? p.upload.done / p.upload.total : p.completed ? 1 : 0;
            const tone = p.state !== 'connected' ? 'danger' : (p.rtt ?? 0) > 150 || p.mode === 'relay' ? 'warn' : 'ok';
            return (
              <motion.div
                key={p.id}
                layout
                className="k-node"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, x: 30 }}
                transition={spring}
                onClick={() => ((e.focusedPeer = p.id), e.changed(true))}
              >
                <div className="k-row-between">
                  <strong>{nodeName(p.id)}</strong>
                  <i className={`k-sq tone-${tone}`} />
                </div>
                <div className="k-mono k-xs">
                  IP: {p.mode === 'relay' ? 'via relay (hidden)' : p.ip ?? (p.candidateType ? 'hidden by browser (mDNS)' : 'resolving…')} {p.mode === 'direct' && `· ${routeLabel(routeOf(p.candidateType, p.ip))}`}
                </div>
                <div className="k-mono k-xs">LATENCY: {p.rtt !== null ? `${Math.round(p.rtt)}ms` : '—'}</div>
                <ProgressBar value={pf} thin tone={tone === 'danger' ? 'danger' : 'primary'} />
              </motion.div>
            );
          })}
        </AnimatePresence>
        {!peers.length && (
          <div className="k-empty">
            {e.role === 'seeder' ? (e.roomCode ? 'Waiting for peers to open your link…' : 'Open a session in Rooms to start streaming.') : 'Not linked to the sender yet.'}
          </div>
        )}
      </motion.div>
        </>
      }
    />
  );
}
