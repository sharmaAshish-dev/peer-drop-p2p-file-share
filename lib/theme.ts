'use client';
import { useSyncExternalStore } from 'react';
import { DARK_QUERY, THEME_COLOR, THEME_KEY as KEY, type Theme } from './theme-boot';

export type ThemePref = 'system' | 'light' | 'dark';
export type { Theme };

const listeners = new Set<() => void>();

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function resolve(pref: ThemePref): Theme {
  if (pref !== 'system') return pref;
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

function apply(animate: boolean) {
  const theme = resolve(readPref());
  const root = document.documentElement;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', THEME_COLOR[theme]));
  if (root.dataset.theme === theme) return;
  if (animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.add('k-theme-anim');
    setTimeout(() => root.classList.remove('k-theme-anim'), 260);
  }
  root.dataset.theme = theme;
}

let subscribed = false;
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!subscribed) {
    subscribed = true;
    const sync = () => {
      apply(true);
      listeners.forEach((f) => f());
    };
    window.matchMedia(DARK_QUERY).addEventListener('change', sync);
    // Another tab changed the setting.
    window.addEventListener('storage', (ev) => ev.key === KEY && sync());
    apply(false);
  }
  return () => listeners.delete(fn);
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* storage blocked: still switch for this page */
  }
  apply(true);
  listeners.forEach((f) => f());
}

/** Current preference and the theme it resolves to. */
export function useTheme(): { pref: ThemePref; theme: Theme } {
  const key = useSyncExternalStore(
    subscribe,
    () => `${readPref()}:${resolve(readPref())}`,
    () => 'system:light',
  );
  const [pref, theme] = key.split(':') as [ThemePref, Theme];
  return { pref, theme };
}
