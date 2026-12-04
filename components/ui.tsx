'use client';
// Shared Kinetic Grid primitives: icons, animated numbers, sparklines, toggles, bars.
import { useEffect, useId, useSyncExternalStore, type ReactNode } from 'react';
import { motion, useSpring, useTransform } from 'motion/react';
import { getEngine } from '@/lib/engine';

export function useEngine() {
  const e = getEngine();
  useSyncExternalStore(e.subscribe, e.getVersion, () => 0);
  return e;
}

export const spring = { type: 'spring', stiffness: 380, damping: 32 } as const;

// ------------------------------------------------------------------ icons
type IconProps = { size?: number; className?: string };
const svg = (children: ReactNode, { size = 16, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
    {children}
  </svg>
);
export const Icon = {
  Logo: (p: IconProps) =>
    svg(
      <>
        <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        {[0, 60, 120, 180, 240, 300].map((a) => (
          <g key={a} transform={`rotate(${a} 12 12)`}>
            <line x1="12" y1="9.5" x2="12" y2="4.5" />
            <circle cx="12" cy="3.4" r="1.4" fill="currentColor" stroke="none" />
          </g>
        ))}
      </>,
      p,
    ),
  Signal: (p: IconProps) =>
    svg(
      <>
        <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        <path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" />
      </>,
      p,
    ),
  Rooms: (p: IconProps) => svg(<><rect x="4" y="4" width="6.5" height="6.5" /><rect x="13.5" y="4" width="6.5" height="6.5" /><rect x="4" y="13.5" width="6.5" height="6.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" /></>, p),
  Transfer: (p: IconProps) => svg(<path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />, p),
  Swarm: (p: IconProps) => svg(<><rect x="3" y="5" width="12" height="9" /><path d="M7 18h12V9" /><path d="M10 9.5h1" /></>, p),
  Settings: (p: IconProps) =>
    svg(
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </>,
      p,
    ),
  User: (p: IconProps) => svg(<><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>, p),
  UserPlus: (p: IconProps) => svg(<><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6" /></>, p),
  Folder: (p: IconProps) => svg(<path d="M3 6.5h6l2 2.5h10v10H3z" />, p),
  File: (p: IconProps) => svg(<><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>, p),
  Upload: (p: IconProps) => svg(<><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v4h16v-4" /></>, p),
  Download: (p: IconProps) => svg(<><path d="M12 4v12M7 11l5 5 5-5" /><path d="M4 16v4h16v-4" /></>, p),
  Pause: (p: IconProps) => svg(<path d="M9 5v14M15 5v14" />, p),
  Play: (p: IconProps) => svg(<path d="M7 5l12 7-12 7z" />, p),
  Router: (p: IconProps) => svg(<><rect x="3" y="13" width="18" height="7" /><path d="M7 16.5h.01M11 16.5h.01M8 9a5 5 0 0 1 8 0M5.5 6.5a9 9 0 0 1 13 0" /></>, p),
  Monitor: (p: IconProps) => svg(<><rect x="3" y="4" width="18" height="12" /><path d="M8 20h8M12 16v4" /></>, p),
  Terminal: (p: IconProps) => svg(<><rect x="3" y="4" width="18" height="16" /><path d="M7 9l3 3-3 3M13 15h4" /></>, p),
  Shield: (p: IconProps) => svg(<><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>, p),
  Key: (p: IconProps) => svg(<><circle cx="7.5" cy="12" r="3.5" /><path d="M11 12h10M18 12v3M15 12v2" /></>, p),
  Flame: (p: IconProps) => svg(<path d="M12 3s5 4.5 5 9.5a5 5 0 0 1-10 0C7 9 9.5 7.5 9.5 7.5S10 10 12 11c0-3 0-5.5 0-8z" />, p),
  Bolt: (p: IconProps) => svg(<path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="currentColor" stroke="none" />, p),
  Copy: (p: IconProps) => svg(<><rect x="8" y="8" width="12" height="12" /><path d="M16 8V4H4v12h4" /></>, p),
  Check: (p: IconProps) => svg(<path d="M5 12.5l4.5 4.5L19 7.5" />, p),
  X: (p: IconProps) => svg(<path d="M6 6l12 12M18 6L6 18" />, p),
  Share: (p: IconProps) => svg(<><circle cx="18" cy="5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" /></>, p),
  Lock: (p: IconProps) => svg(<><rect x="5" y="11" width="14" height="10" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>, p),
  Plus: (p: IconProps) => svg(<path d="M12 5v14M5 12h14" />, p),
  Trash: (p: IconProps) => svg(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />, p),
  Grip: (p: IconProps) =>
    svg(
      <>
        {[6, 12, 18].map((y) => (
          <g key={y}>
            <circle cx="9" cy={y} r="1.3" fill="currentColor" stroke="none" />
            <circle cx="15" cy={y} r="1.3" fill="currentColor" stroke="none" />
          </g>
        ))}
      </>,
      p,
    ),
  Sun: (p: IconProps) => svg(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>, p),
  Moon: (p: IconProps) => svg(<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />, p),
  ChevronUp: (p: IconProps) => svg(<path d="M6 15l6-6 6 6" />, p),
  ChevronDown: (p: IconProps) => svg(<path d="M6 9l6 6 6-6" />, p),
};

// ------------------------------------------------------------------ building blocks
export function Label({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`k-label ${className}`}>{children}</div>;
}

export function AnimatedNumber({ value, format = (v) => v.toFixed(0), className }: { value: number; format?: (v: number) => string; className?: string }) {
  const s = useSpring(value, { stiffness: 90, damping: 22, mass: 0.6 });
  const text = useTransform(s, (v) => format(v));
  useEffect(() => {
    s.set(Number.isFinite(value) ? value : 0);
  }, [s, value]);
  return <motion.span className={className}>{text}</motion.span>;
}

export function ProgressBar({ value, tone = 'primary', thin }: { value: number; tone?: 'primary' | 'danger' | 'ink'; thin?: boolean }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className={`k-bar ${thin ? 'thin' : ''}`} role="progressbar" aria-valuenow={Math.round(v * 100)} aria-valuemin={0} aria-valuemax={100}>
      <motion.div className={`k-bar-fill tone-${tone}`} initial={false} animate={{ scaleX: v }} transition={{ type: 'spring', stiffness: 120, damping: 24 }} />
    </div>
  );
}

export function Sparkline({ data, height = 56, fill = false, className = '' }: { data: number[]; height?: number; fill?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '');
  const w = 300;
  const max = Math.max(1, ...data);
  const step = w / Math.max(1, data.length - 1);
  const pts = data.map((v, i) => [i * step, height - 4 - (v / max) * (height - 10)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${w},${height} L0,${height} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={`k-spark ${className}`} style={{ height }}>
      {fill && (
        <>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.35" />
              <stop offset="100%" stopColor="var(--cyan)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <motion.path initial={false} animate={{ d: area }} transition={{ duration: 0.5, ease: 'easeOut' }} fill={`url(#${id})`} stroke="none" />
        </>
      )}
      <motion.path initial={false} animate={{ d: line }} transition={{ duration: 0.5, ease: 'easeOut' }} fill="none" stroke="currentColor" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`k-toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <motion.span className="k-toggle-knob" layout transition={spring} />
    </button>
  );
}

export function Btn({
  children,
  variant = 'primary',
  onClick,
  disabled,
  className = '',
  type = 'button',
  title,
}: {
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'outline' | 'danger' | 'ink' | 'ghost';
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  type?: 'button' | 'submit';
  title?: string;
}) {
  return (
    <motion.button
      type={type}
      title={title}
      className={`k-btn k-btn-${variant} ${className}`}
      onClick={onClick}
      disabled={disabled}
      whileHover={disabled ? undefined : { y: -1 }}
      whileTap={disabled ? undefined : { scale: 0.96, y: 0 }}
      transition={spring}
    >
      {children}
    </motion.button>
  );
}

export function LiveDot({ tone = 'primary' }: { tone?: 'primary' | 'danger' | 'muted' }) {
  return (
    <span className={`k-live tone-${tone}`}>
      <motion.span className="k-live-ring" animate={{ scale: [1, 2.4], opacity: [0.6, 0] }} transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }} />
    </span>
  );
}

export function Panel({ children, className = '', dark }: { children: ReactNode; className?: string; dark?: boolean }) {
  return (
    <motion.section className={`k-panel ${dark ? 'dark' : ''} ${className}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
      {children}
    </motion.section>
  );
}

/** Page layout: main column + side panel on desktop, one stacked column on phones. */
export function Split({ main, side, className = '' }: { main: ReactNode; side?: ReactNode; className?: string }) {
  return (
    <div className={`k-split ${side ? '' : 'solo'} ${className}`}>
      <div className="k-split-main">{main}</div>
      {side && <aside className="k-split-side">{side}</aside>}
    </div>
  );
}

export const fmtClock =(t: number) => new Date(t).toLocaleTimeString([], { hour12: false });
