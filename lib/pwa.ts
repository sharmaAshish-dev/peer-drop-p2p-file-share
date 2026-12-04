import { useSyncExternalStore } from 'react';

/** Chromium's install prompt event (not in the DOM typings). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());

let started = false;
/**
 * Registers the service worker (production only: in dev it would cache HMR assets) and keeps the
 * browser's install prompt so an "Install app" button can show it later.
 */
export function startPwa() {
  if (started || typeof window === 'undefined') return;
  started = true;
  installed = isStandalone();
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault(); // show our own button instead of the mini-infobar
    deferred = ev as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferred = null;
    notify();
  });
  if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
    const register = () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export type InstallState = 'installed' | 'available' | 'ios' | 'unavailable';

function state(): InstallState {
  if (installed) return 'installed';
  if (deferred) return 'available';
  if (isIos()) return 'ios'; // Safari has no prompt API: Share → Add to Home Screen
  return 'unavailable';
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    state,
    () => 'unavailable',
  );
}

export async function promptInstall() {
  const ev = deferred;
  if (!ev) return;
  deferred = null;
  await ev.prompt();
  const { outcome } = await ev.userChoice;
  if (outcome === 'accepted') installed = true;
  notify();
}
