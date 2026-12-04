'use client';
import { AnimatePresence, motion } from 'motion/react';
import { fmtBytes, shortId } from '@/lib/protocol';
import { APP_VERSION, RELEASE_URL } from '@/lib/version';
import { promptInstall, useInstallState } from '@/lib/pwa';
import { setThemePref, useTheme, type ThemePref } from '@/lib/theme';
import { AnimatedNumber, Btn, fmtClock, Icon, Label, Panel, ProgressBar, Sparkline, Split, Toggle, useEngine } from './ui';

function NumberField({ label, value, min, max, onChange, suffix }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <label className="k-field">
      <Label>{label}</Label>
      <div className="k-row gap-s">
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(ev) => {
            const v = Math.round(Number(ev.target.value));
            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
          }}
        />
        {suffix && <small>{suffix}</small>}
      </div>
    </label>
  );
}

const THEME_OPTIONS: [ThemePref, string, (p: { size?: number }) => React.ReactNode][] = [
  ['system', 'SYSTEM', Icon.Monitor],
  ['light', 'LIGHT', Icon.Sun],
  ['dark', 'DARK', Icon.Moon],
];

export function SettingsView() {
  const e = useEngine();
  const { pref: themePref } = useTheme();
  const install = useInstallState();
  const s = e.settings;
  const uptime = e.uptimeRatio * 100;
  const linkMs = e.lastOnlineAt ? Date.now() - e.lastOnlineAt : 0;
  const h = Math.floor(linkMs / 3600000);
  const m = Math.floor((linkMs % 3600000) / 60000);
  const connLogs = e.logs.filter((l) => l.cat === 'conn').slice(-6).reverse();
  const lifetime = e.history.reduce((acc, r) => ({ bytes: acc.bytes + r.bytesTransferred, done: acc.done + r.completedTransfers }), { bytes: 0, done: 0 });

  return (
    <Split
      className="side-first"
      side={
        <>
      <Panel className="k-settings-head">
        <h2>Node Settings</h2>
        <div className="k-mono k-xs">
          Active Node: node-{e.nodeId ? shortId(e.nodeId).slice(1) : '…'} // Status: {e.socketState === 'online' ? 'Optimized' : e.socketState === 'connecting' ? 'Booting' : 'Offline'}
        </div>
      </Panel>

      <Panel>
        <div className="k-row-between">
          <Label>UPTIME STABILITY</Label>
          <motion.span className="k-accent" animate={{ opacity: [1, 0.4, 1] }} transition={{ duration: 2, repeat: Infinity }}>
            <Icon.Bolt size={18} />
          </motion.span>
        </div>
        <div className="k-big2">
          <AnimatedNumber value={uptime} format={(v) => v.toFixed(1)} />
          <small>%</small>
        </div>
        <ProgressBar value={uptime / 100} thin />
        <div className="k-mono k-xs k-mt-s">
          Continuous peer-lock: {h}h {m}m
        </div>
      </Panel>

      <Panel>
        <div className="k-row-between">
          <Label>CONNECTION LOG</Label>
          <button className="k-link" onClick={() => e.exportLog()}>
            EXPORT
          </button>
        </div>
        <ul className="k-connlog">
          <AnimatePresence initial={false}>
            {connLogs.map((l) => (
              <motion.li key={l.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0 }} className={`lv-${l.level}`}>
                <span className="k-dim">{fmtClock(l.t).slice(0, 5)}</span> {l.text}
              </motion.li>
            ))}
          </AnimatePresence>
          {!connLogs.length && <li className="k-dim">no connection events yet</li>}
        </ul>
      </Panel>

      <Panel className="k-flowviz">
        <Sparkline data={e.throughput} height={120} fill />
        <span className="k-flowviz-label">DATA_FLOW_VIZ · 90s</span>
      </Panel>
        </>
      }
      main={
        <>

      <Panel className="k-group">
        <Label className="k-group-title">01_NETWORK_TOPOLOGY</Label>
        <div className="k-setting">
          <div>
            <strong>Direct P2P (WebRTC)</strong>
            <small>Try a direct encrypted link via STUN hole-punching before using the relay</small>
          </div>
          <Toggle on={s.direct} onChange={(v) => e.updateSettings({ direct: v })} label="Direct P2P" />
        </div>
        <div className="k-setting">
          <div>
            <strong>Auto-Fallback</strong>
            <small>Switch to the end-to-end encrypted WebSocket relay if no direct path appears within 8s</small>
          </div>
          <Toggle on={s.autoFallback} onChange={(v) => e.updateSettings({ autoFallback: v })} label="Auto-Fallback" />
        </div>
      </Panel>

      <Panel className="k-group">
        <Label className="k-group-title">02_CONNECTION_THRESHOLDS</Label>
        <div className="k-setting">
          <div>
            <strong>Peer Connections</strong>
            <small>Maximum simultaneous receivers per session</small>
          </div>
          <motion.span key={s.maxPeers} className="k-badge" initial={{ scale: 1.3 }} animate={{ scale: 1 }}>
            {s.maxPeers}
          </motion.span>
        </div>
        <input
          type="range"
          className="k-range"
          min={1}
          max={e.config?.maxGuests ?? 64}
          value={s.maxPeers}
          onChange={(ev) => e.updateSettings({ maxPeers: Number(ev.target.value) })}
          aria-label="Peer connections"
          style={{ ['--fill' as string]: `${((s.maxPeers - 1) / Math.max(1, (e.config?.maxGuests ?? 64) - 1)) * 100}%` }}
        />
        <div className="k-row-between k-mono k-xs k-dim">
          <span>MIN (1)</span>
          <span>MAX ({e.config?.maxGuests ?? 64})</span>
        </div>
        <div className="k-fields">
          <NumberField label="PARALLEL STREAMS" value={s.parallelUploads} min={1} max={16} onChange={(v) => e.updateSettings({ parallelUploads: v })} />
          <NumberField label="UPLOAD CAP" value={s.uploadCapMBs} min={0} max={10000} suffix="MB/s · 0=∞" onChange={(v) => e.updateSettings({ uploadCapMBs: v })} />
        </div>
        <label className="k-field">
          <Label>NODE DISPLAY NAME</Label>
          <input value={s.displayName} maxLength={60} placeholder="Shown to peers (optional)" onChange={(ev) => e.updateSettings({ displayName: ev.target.value })} />
        </label>
      </Panel>

      <Panel className="k-group">
        <Label className="k-group-title">03_SECURITY_PROTOCOLS</Label>
        <div className="k-e2e">
          <Icon.Shield size={22} />
          <div className="grow">
            <strong>End-to-End Encryption</strong>
            <small>AES-256-GCM · WebCrypto · key in link #fragment, never sent to the server</small>
          </div>
          <span className="k-tag tag-ok">ENABLED</span>
        </div>
        <Btn variant="outline" className="k-wide" disabled={e.role !== 'seeder' || !e.roomCode} onClick={() => e.regenerateKeys()} title="New key and room code; current link stops working">
          <Icon.Key /> REGENERATE KEYS
        </Btn>
        <Btn variant="danger" className="k-wide" disabled={!e.peers.size} onClick={() => e.flushPeers()}>
          <Icon.Flame /> FLUSH PEER LIST
        </Btn>
      </Panel>

      <Panel className="k-group">
        <Label className="k-group-title">04_METADATA_STORE</Label>
        <div className="k-setting">
          <div>
            <strong>{e.config?.storage === 'firestore' ? 'Firebase Firestore' : 'In-memory (no Firebase configured)'}</strong>
            <small>Stores room status, sizes and transfer counts. File names are stored only as ciphertext.</small>
          </div>
          <span className={`k-tag ${e.config?.storage === 'firestore' ? 'tag-ok' : 'tag-waiting'}`}>{(e.config?.storage ?? '…').toUpperCase()}</span>
        </div>
        <div className="k-fields">
          <div className="k-field">
            <Label>SESSIONS (30D)</Label>
            <strong className="k-mid">{e.history.length}</strong>
          </div>
          <div className="k-field">
            <Label>BYTES SERVED</Label>
            <strong className="k-mid">{fmtBytes(lifetime.bytes)}</strong>
          </div>
        </div>
      </Panel>

      <Panel className="k-group">
        <Label className="k-group-title">05_APPEARANCE_&amp;_APP</Label>
        <div className="k-setting">
          <div>
            <strong>Theme</strong>
            <small>System follows your device&apos;s light or dark setting.</small>
          </div>
          <div className="k-seg" role="group" aria-label="Theme">
            {THEME_OPTIONS.map(([value, label, Ico]) => (
              <button key={value} aria-pressed={themePref === value} onClick={() => setThemePref(value)}>
                <Ico size={13} /> {label}
              </button>
            ))}
          </div>
        </div>
        <div className="k-setting">
          <div>
            <strong>Install PeerDrop</strong>
            <small>
              {install === 'installed'
                ? 'Installed: PeerDrop opens in its own window and loads without a connection.'
                : install === 'ios'
                  ? 'In Safari, tap Share, then Add to Home Screen.'
                  : install === 'available'
                    ? 'Add PeerDrop to your home screen or dock, with its own window.'
                    : 'Use your browser menu to install, or open PeerDrop in Chrome, Edge or Safari.'}
            </small>
          </div>
          {install === 'available' ? (
            <Btn onClick={() => promptInstall()}>
              <Icon.Download /> INSTALL
            </Btn>
          ) : (
            <span className={`k-tag ${install === 'installed' ? 'tag-ok' : 'tag-waiting'}`}>{install === 'installed' ? 'INSTALLED' : 'APP'}</span>
          )}
        </div>
      </Panel>

      <Panel className="k-group">
        <Label className="k-group-title">06_ABOUT</Label>
        <div className="k-setting">
          <div>
            <strong>PeerDrop v{APP_VERSION}</strong>
            <small>Open source under the MIT license.</small>
          </div>
          <a className="k-version" href={RELEASE_URL} target="_blank" rel="noopener noreferrer">
            RELEASE NOTES
          </a>
        </div>
      </Panel>
        </>
      }
    />
  );
}
