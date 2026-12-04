'use client';
import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { bytesParts, shortId } from '@/lib/protocol';
import { LogStream } from './LogStream';
import { AnimatedNumber, Icon, Label, Panel, ProgressBar, Split, spring, useEngine } from './ui';

const COLS = 18;
const ROWS = 15;
const CELLS = COLS * ROWS;

function ChunkMap() {
  const e = useEngine();
  const map = e.chunkMap();
  const done = Math.round(Math.max(0, map.done) * CELLS);
  const inflight = Math.max(map.inflight > 0 ? 1 : 0, Math.round(map.inflight * CELLS));
  const [hover, setHover] = useState<number | null>(null);
  // Deterministic scatter so the grid reads like a chunk map rather than a progress bar.
  const order = useMemo(() => {
    const idx = Array.from({ length: CELLS }, (_, i) => i);
    let seed = 7;
    for (let i = CELLS - 1; i > 0; i--) {
      seed = (seed * 16807) % 2147483647;
      const j = seed % (i + 1);
      [idx[i], idx[j]] = [idx[j]!, idx[i]!];
    }
    const rank = new Array<number>(CELLS);
    idx.forEach((cell, r) => (rank[cell] = r));
    return rank;
  }, []);

  return (
    <div className="k-chunkmap" onMouseLeave={() => setHover(null)}>
      <div className="k-chunk-grid" style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)` }}>
        {order.map((rank, cell) => {
          const st = rank < done ? 'done' : rank < done + inflight ? 'flight' : 'empty';
          return (
            <motion.i
              key={cell}
              className={`k-cell ${st}`}
              initial={false}
              animate={st === 'flight' ? { scale: [1, 0.7, 1] } : { scale: 1 }}
              transition={st === 'flight' ? { duration: 0.9, repeat: Infinity } : spring}
              onMouseEnter={() => setHover(rank)}
            />
          );
        })}
      </div>
      <div className="k-chunk-legend">
        <span>{map.label}</span>
        <span>
          <i className="k-cell done" /> {Math.round(Math.max(0, map.done) * 100)}%<i className="k-cell flight" /> IN-FLIGHT
          {hover !== null && <em> · cell {hover + 1}/{CELLS}</em>}
        </span>
      </div>
    </div>
  );
}

export function SwarmView() {
  const e = useEngine();
  const peers = [...e.peers.values()];
  const health = e.networkHealth;
  const [tv, tu] = bytesParts(e.currentRate);

  const rows = [
    ...(e.role === 'seeder'
      ? [{ id: e.nodeId || 'local', role: 'SEEDER', rtt: 0, rate: e.currentRate, self: true, kickable: false }]
      : []),
    ...peers.map((p) => ({
      id: p.id,
      role: e.role === 'guest' ? 'SEEDER' : p.upload?.active ? 'LEECHER' : p.completed ? 'COMPLETE' : 'IDLE',
      rtt: p.rtt,
      rate: p.rate,
      self: false,
      kickable: e.role === 'seeder',
    })),
    ...(e.role === 'guest' ? [{ id: e.nodeId || 'local', role: e.download ? 'LEECHER' : e.phase === 'done' ? 'COMPLETE' : 'IDLE', rtt: 0, rate: e.currentRate, self: true, kickable: false }] : []),
  ];

  return (
    <Split
      main={
        <>
      <Panel className="k-swarm">
        <div className="k-swarm-stats">
          <div>
            <Label>TOTAL PEERS</Label>
            <div className="k-big2 k-accent">
              <AnimatedNumber value={peers.length + 1} format={(v) => Math.round(v).toLocaleString()} />
            </div>
          </div>
          <div>
            <Label>NETWORK HEALTH</Label>
            <div className="k-big2">
              <AnimatedNumber value={health ?? 0} format={(v) => v.toFixed(1)} />
              <small>%</small>
            </div>
          </div>
        </div>
        <ChunkMap />
        <div className="k-swarm-tp">
          <div className="k-row-between">
            <Label>SWARM_THROUGHPUT</Label>
            <span className="k-mono k-accent k-xs">
              {tv} {tu}/s
            </span>
          </div>
          <ProgressBar value={e.peakRate ? e.currentRate / e.peakRate : 0} thin />
        </div>
        <div className="k-table">
          <div className="k-table-head">
            <span>PEER_ID</span>
            <span>ROLE</span>
            <span>LATENCY</span>
            <span>THROUGHPUT</span>
          </div>
          <AnimatePresence initial={false}>
            {rows.map((r) => {
              const [v, u] = bytesParts(r.rate);
              return (
                <motion.div
                  key={r.id}
                  layout
                  className={`k-table-row ${e.focusedPeer === r.id ? 'focused' : ''} ${r.self ? 'self' : ''}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0 }}
                  onClick={() => !r.self && ((e.focusedPeer = r.id), e.changed(true))}
                >
                  <span className="k-mono">
                    {shortId(r.id)}
                    {r.self && <em> (you)</em>}
                  </span>
                  <span>
                    <span className={`k-role role-${r.role.toLowerCase()}`}>{r.role}</span>
                  </span>
                  <span className="k-mono">{r.rtt === null ? '—' : `${Math.round(r.rtt)}ms`}</span>
                  <span className="k-mono k-tp">
                    {v} {u}/s
                    {r.kickable && (
                      <button
                        className="k-icon-btn k-kick"
                        aria-label={`Disconnect ${shortId(r.id)}`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          e.kick(r.id);
                        }}
                      >
                        <Icon.X size={12} />
                      </button>
                    )}
                  </span>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </Panel>
        </>
      }
      side={
        <>
      <LogStream dark limit={16} />
        </>
      }
    />
  );
}
