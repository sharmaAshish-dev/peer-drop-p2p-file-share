'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { InviteSheet } from './InviteSheet';
import { RoomView, protocolLabel } from './RoomView';
import { SettingsView } from './SettingsView';
import { SwarmView } from './SwarmView';
import { TransferView } from './TransferView';
import { fmtBytes } from '@/lib/protocol';
import { startPwa } from '@/lib/pwa';
import { setThemePref, useTheme } from '@/lib/theme';
import { APP_VERSION, RELEASE_URL } from '@/lib/version';
import { Btn, Icon, Label, LiveDot, spring, useEngine } from './ui';

type Tab = 'rooms' | 'transfer' | 'swarm' | 'settings';
const TABS: { id: Tab; label: string; title: string; icon: (p: { size?: number }) => ReactNode }[] = [
  { id: 'rooms', label: 'Rooms', title: 'Session Room', icon: Icon.Rooms },
  { id: 'transfer', label: 'Transfer', title: 'Live Transfer', icon: Icon.Transfer },
  { id: 'swarm', label: 'Swarm', title: 'Peer Swarm', icon: Icon.Swarm },
  { id: 'settings', label: 'Settings', title: 'Node Settings', icon: Icon.Settings },
];

function useMediaQuery(q: string) {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(q);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(q).matches,
    () => false,
  );
}

/** Walks dropped folders (webkitGetAsEntry) so the receiver gets the original tree. */
async function filesFromDataTransfer(dt: DataTransfer): Promise<{ file: File; path: string }[]> {
  const entries = Array.from(dt.items)
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.())
    .filter((x): x is FileSystemEntry => !!x);
  if (!entries.length) return Array.from(dt.files).map((file) => ({ file, path: file.name }));
  const out: { file: File; path: string }[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, path: prefix + file.name });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const entry of entries) await walk(entry, '');
  return out;
}

/** One-tap switch between light and dark (Node Settings also offers "System"). */
function ThemeButton() {
  const { theme } = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button className="k-icon-btn k-theme-btn" onClick={() => setThemePref(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === 'dark' ? <Icon.Sun size={16} /> : <Icon.Moon size={16} />}
    </button>
  );
}

function TopBar({ onUser }: { onUser: () => void }) {
  const e = useEngine();
  const tone = e.socketState === 'online' ? 'on' : e.socketState === 'connecting' ? 'wait' : 'off';
  return (
    <header className="k-top">
      <div className="k-brand">
        <motion.span animate={{ rotate: 360 }} transition={{ duration: 18, repeat: Infinity, ease: 'linear' }} className="k-brand-logo">
          <Icon.Logo size={20} />
        </motion.span>
        <span>PEERDROP</span>
        <span className="k-brand-sub">CORE_LINK</span>
      </div>
      <div className="k-row gap-s">
        <span className={`k-signal ${tone}`} title={`Signaling ${e.socketState}`}>
          <Icon.Signal size={18} />
        </span>
        <ThemeButton />
        <button className="k-icon-btn boxed" onClick={onUser} aria-label="Node settings">
          <Icon.User size={15} />
        </button>
      </div>
    </header>
  );
}

function Sidebar({ tab, go }: { tab: Tab; go: (t: Tab) => void }) {
  const e = useEngine();
  const files = e.role === 'seeder' ? e.files.length : e.manifest.length;
  const bytes = e.role === 'seeder' ? e.totalBytes : e.manifest.reduce((s, f) => s + f.size, 0);
  const code = e.roomCode ? `${e.roomCode.slice(0, 3)}-${e.roomCode.slice(3)}`.toUpperCase() : null;
  return (
    <aside className="k-sidebar">
      <div className="k-brand">
        <motion.span animate={{ rotate: 360 }} transition={{ duration: 18, repeat: Infinity, ease: 'linear' }} className="k-brand-logo">
          <Icon.Logo size={22} />
        </motion.span>
        <span>PEERDROP</span>
        <span className="k-brand-sub">P2P</span>
        <a className="k-version" href={RELEASE_URL} target="_blank" rel="noopener noreferrer" title="Release notes">
          v{APP_VERSION}
        </a>
      </div>
      <nav className="k-side-nav" aria-label="Sections">
        {TABS.map((t, i) => (
          <button key={t.id} className={`k-side-btn ${tab === t.id ? 'active' : ''}`} onClick={() => go(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            {tab === t.id && <motion.span layoutId="side-indicator" className="k-side-ind" transition={spring} />}
            <t.icon size={17} />
            <span className="grow">{t.title}</span>
            {t.id === 'transfer' && e.progress.active && <LiveDot />}
            {t.id === 'swarm' && e.peers.size > 0 && <span className="k-nav-badge static">{e.peers.size}</span>}
            <kbd>{i + 1}</kbd>
          </button>
        ))}
      </nav>
      <div className="grow" />
      <motion.div className="k-side-card" layout transition={spring}>
        <Label>{e.role === 'seeder' ? 'YOUR SESSION' : 'RECEIVING FROM'}</Label>
        <AnimatePresence mode="wait">
          <motion.div key={code ?? 'none'} className="k-side-code" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}>
            {code ?? 'No active session'}
          </motion.div>
        </AnimatePresence>
        <small>
          {files} object{files === 1 ? '' : 's'} · {fmtBytes(bytes)}
        </small>
        <small>
          {e.peers.size} peer{e.peers.size === 1 ? '' : 's'} · {protocolLabel(e)}
        </small>
        {e.role === 'seeder' && !e.roomCode && files > 0 && (
          <Btn className="k-wide" onClick={() => (go('rooms'), e.openSession())} disabled={e.socketState !== 'online' || e.opening}>
            <Icon.Bolt /> OPEN SESSION
          </Btn>
        )}
      </motion.div>
      <div className="k-side-foot">
        <span className={`k-dot ${e.socketState}`} />
        <span className="grow">{e.socketState === 'online' ? 'Signaling online' : e.socketState === 'connecting' ? 'Connecting…' : 'Offline'}</span>
        <span className="k-dim">{e.config?.storage === 'firestore' ? 'Firestore' : 'Memory'}</span>
      </div>
    </aside>
  );
}

function StatusPill() {
  const e = useEngine();
  const health = e.networkHealth;
  return (
    <div className={`k-pill ${e.socketState}`} title="Signaling and network health">
      <Icon.Signal size={15} />
      <span>{e.socketState.toUpperCase()}</span>
      {health !== null && e.peers.size > 0 && <span className="k-dim">· {health.toFixed(0)}%</span>}
    </div>
  );
}

function ChatToast() {
  const e = useEngine();
  const last = [...e.logs].reverse().find((l) => l.level === 'msg' && !l.text.startsWith('you →'));
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    if (!last || Date.now() - last.t > 5000) return;
    setShown(last.id);
    const t = setTimeout(() => setShown(null), 5000);
    return () => clearTimeout(t);
  }, [last?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AnimatePresence>
      {shown && last && (
        <motion.div className="k-toast" initial={{ y: -30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -30, opacity: 0 }} transition={spring} onClick={() => setShown(null)}>
          <Icon.Terminal size={14} /> {last.text}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function PeerDropApp() {
  const e = useEngine();
  const desktop = useMediaQuery('(min-width: 960px)');
  const [tab, setTab] = useState<Tab>('rooms');
  const [dir, setDir] = useState(1);
  const [invite, setInvite] = useState(false);
  const [dragging, setDragging] = useState<{ count: number; guest: boolean } | null>(null);

  useEffect(() => e.start(), [e]);
  useEffect(() => startPwa(), []);

  // Deep linking: the current view lives in ?view= so refresh, back/forward and shared URLs keep it.
  // URL() preserves the #fragment, which carries the share key for receivers.
  const tabRef = useRef<Tab>('rooms');
  const show = useCallback((t: Tab, push: boolean) => {
    if (t === tabRef.current) return;
    const idx = (x: Tab) => TABS.findIndex((y) => y.id === x);
    setDir(idx(t) >= idx(tabRef.current) ? 1 : -1);
    tabRef.current = t;
    setTab(t);
    if (push) {
      const url = new URL(location.href);
      if (t === 'rooms') url.searchParams.delete('view');
      else url.searchParams.set('view', t);
      history.pushState(null, '', url);
    }
  }, []);
  const go = (t: Tab) => show(t, true);
  useEffect(() => {
    const sync = () => {
      const v = new URLSearchParams(location.search).get('view');
      show(TABS.some((x) => x.id === v) ? (v as Tab) : 'rooms', false);
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [show]);

  // Global drag & drop, paste-to-add, and keyboard shortcuts 1-4.
  useEffect(() => {
    let depth = 0;
    // Only external file drags; in-app drags (drag-out rows, reordering) carry no 'Files' type.
    const isFiles = (ev: DragEvent) => !!ev.dataTransfer?.types.includes('Files');
    const enter = (ev: DragEvent) => {
      if (!isFiles(ev)) return;
      ev.preventDefault();
      depth++;
      const count = Array.from(ev.dataTransfer!.items).filter((i) => i.kind === 'file').length;
      setDragging({ count, guest: e.role === 'guest' });
    };
    const over = (ev: DragEvent) => {
      if (!isFiles(ev)) return;
      // Always prevent the default: otherwise the browser opens the file and navigates away mid-transfer.
      ev.preventDefault();
      ev.dataTransfer!.dropEffect = e.role === 'seeder' ? 'copy' : 'none';
    };
    const leave = (ev: DragEvent) => {
      if (!isFiles(ev)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(null);
    };
    const drop = async (ev: DragEvent) => {
      if (!isFiles(ev)) return;
      ev.preventDefault();
      depth = 0;
      setDragging(null);
      if (e.role !== 'seeder') return;
      e.addFiles(await filesFromDataTransfer(ev.dataTransfer!));
      show('rooms', true);
    };
    const paste = (ev: ClipboardEvent) => {
      if (e.role !== 'seeder' || !ev.clipboardData?.files.length) return;
      const el = ev.target as HTMLElement;
      if (el.closest?.('input, textarea, [contenteditable]')) return;
      ev.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const files = Array.from(ev.clipboardData.files).map((f, i) => {
        // Pasted screenshots are all named "image.png": give them unique, meaningful names.
        const generic = /^image\.(png|jpe?g|gif|webp)$/i.test(f.name);
        const name = generic ? `pasted-${stamp}${i ? `-${i}` : ''}.${f.name.split('.').pop()}` : f.name;
        const file = generic ? new File([f], name, { type: f.type, lastModified: Date.now() + i }) : f;
        return { file, path: name };
      });
      e.addFiles(files);
      show('rooms', true);
    };
    window.addEventListener('paste', paste);
    const key = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement;
      if (el.closest('input, textarea, [contenteditable]') || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const t = TABS[Number(ev.key) - 1];
      if (t) show(t.id, true);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('keydown', key);
      window.removeEventListener('paste', paste);
    };
  }, [e, show]);

  const views: Record<Tab, ReactNode> = {
    rooms: <RoomView onInvite={() => setInvite(true)} />,
    transfer: <TransferView />,
    swarm: <SwarmView />,
    settings: <SettingsView />,
  };
  const transferActive = e.progress.active;

  const page = (
    <AnimatePresence mode="wait" custom={dir} initial={false}>
      <motion.div
        key={tab}
        custom={dir}
        variants={{
          enter: (d: number) => (desktop ? { y: 14, opacity: 0 } : { x: d * 40, opacity: 0 }),
          center: { x: 0, y: 0, opacity: 1 },
          exit: (d: number) => (desktop ? { y: -10, opacity: 0 } : { x: d * -40, opacity: 0 }),
        }}
        initial="enter"
        animate="center"
        exit="exit"
        transition={{ duration: 0.22, ease: 'easeOut' }}
      >
        {views[tab]}
      </motion.div>
    </AnimatePresence>
  );
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <MotionConfig reducedMotion="user">
    <div className={`k-app ${desktop ? 'desktop' : ''}`}>
      {desktop ? (
        <div className="k-shell">
          <Sidebar tab={tab} go={go} />
          <div className="k-shell-main">
            <header className="k-pagebar">
              <div>
                <Label>PEERDROP / {current.label.toUpperCase()}</Label>
                <h1>{current.title}</h1>
              </div>
              <div className="k-row gap">
                <ThemeButton />
                <StatusPill />
                {e.shareLink && (
                  <Btn onClick={() => setInvite(true)}>
                    <Icon.UserPlus /> INVITE PEER
                  </Btn>
                )}
              </div>
            </header>
            <main className="k-page">{page}</main>
          </div>
        </div>
      ) : (
        <div className="k-device single">
          <TopBar onUser={() => go('settings')} />
          <main className="k-device-body">{page}</main>
          <nav className="k-nav" aria-label="Sections">
            {TABS.map((t) => (
              <button key={t.id} className={`k-nav-btn ${tab === t.id ? 'active' : ''}`} onClick={() => go(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
                {tab === t.id && <motion.span layoutId="nav-indicator" className="k-nav-ind" transition={spring} />}
                <motion.span whileTap={{ scale: 0.85 }} className="k-nav-icon">
                  <t.icon size={18} />
                  {t.id === 'transfer' && transferActive && <LiveDot />}
                  {t.id === 'swarm' && e.peers.size > 0 && <span className="k-nav-badge">{e.peers.size}</span>}
                </motion.span>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
        </div>
      )}

      <AnimatePresence>
        {dragging && (
          <motion.div className={`k-dropzone-overlay ${dragging.guest ? 'blocked' : ''}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div className="k-dropzone-card" initial={{ scale: 0.9 }} animate={{ scale: 1 }} transition={spring}>
              {dragging.guest ? (
                <>
                  <Icon.X size={40} />
                  <strong>YOU ARE RECEIVING</strong>
                  <small>Only the sender can add files here. Open PeerDrop in a new tab to send your own.</small>
                </>
              ) : (
                <>
                  <motion.span animate={{ y: [0, -8, 0] }} transition={{ duration: 1.2, repeat: Infinity }}>
                    <Icon.Upload size={40} />
                  </motion.span>
                  <strong>
                    RELEASE TO STAGE {dragging.count > 0 ? `${dragging.count} ITEM${dragging.count === 1 ? '' : 'S'}` : 'OBJECTS'}
                  </strong>
                  <small>{e.roomCode ? 'Added to your live session: peers see them immediately' : 'Folders keep their structure · duplicates are skipped'}</small>
                </>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <ChatToast />
      <InviteSheet link={e.shareLink} open={invite} onClose={() => setInvite(false)} password={e.role === 'seeder' ? !!e.password : false} />
    </div>
    </MotionConfig>
  );
}
