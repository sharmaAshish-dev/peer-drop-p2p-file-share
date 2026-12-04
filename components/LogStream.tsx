'use client';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fmtClock, Icon, useEngine } from './ui';
import type { LogCat } from '@/lib/engine';

/** SYSTEM_LOG_STREAM with an EXECUTE_CMD prompt (help · peers · say · pause · kick …). */
export function LogStream({ dark, limit = 60, cats, withInput = true, title = 'SYSTEM_LOG_STREAM' }: { dark?: boolean; limit?: number; cats?: LogCat[]; withInput?: boolean; title?: string }) {
  const e = useEngine();
  const [cmd, setCmd] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const entries = (cats ? e.logs.filter((l) => cats.includes(l.cat)) : e.logs).slice(-limit);
  const lastId = entries[entries.length - 1]?.id;

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [lastId]);

  const onKey = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Enter' && cmd.trim()) {
      e.exec(cmd);
      setHist((h) => [...h.slice(-30), cmd]);
      setHi(-1);
      setCmd('');
    } else if (ev.key === 'ArrowUp' && hist.length) {
      const i = hi < 0 ? hist.length - 1 : Math.max(0, hi - 1);
      setHi(i);
      setCmd(hist[i]!);
      ev.preventDefault();
    } else if (ev.key === 'ArrowDown' && hi >= 0) {
      const i = hi + 1;
      setHi(i >= hist.length ? -1 : i);
      setCmd(i >= hist.length ? '' : hist[i]!);
    }
  };

  return (
    <div className={`k-log ${dark ? 'dark' : ''}`}>
      <div className="k-log-head">
        <span>{title}</span>
        {dark ? <span className="k-dim">v0.1 · {e.logs.length} EVT</span> : <Icon.Terminal size={14} />}
      </div>
      <div className="k-log-body" ref={bodyRef} aria-live="polite">
        <AnimatePresence initial={false}>
          {entries.map((l) => (
            <motion.div
              key={l.id}
              className={`k-log-line lv-${l.level}`}
              initial={{ opacity: 0, x: -8, backgroundColor: 'rgba(6,182,212,0.18)' }}
              animate={{ opacity: 1, x: 0, backgroundColor: 'rgba(6,182,212,0)' }}
              transition={{ duration: 0.45 }}
            >
              <span className="k-log-t">[{fmtClock(l.t)}]</span> {l.text}
            </motion.div>
          ))}
        </AnimatePresence>
        {!entries.length && <div className="k-log-line k-dim">[idle] awaiting events…</div>}
      </div>
      {withInput && (
        <label className="k-log-input">
          <span>$</span>
          <input
            value={cmd}
            onChange={(ev) => setCmd(ev.target.value)}
            onKeyDown={onKey}
            placeholder="EXECUTE_CMD… (try help)"
            spellCheck={false}
            autoComplete="off"
            aria-label="Command"
          />
        </label>
      )}
    </div>
  );
}
