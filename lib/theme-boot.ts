// Theme constants with no React imports, so the server layout can use them (see lib/theme.ts).

export type Theme = 'light' | 'dark';

export const THEME_KEY = 'peerdrop.theme';
export const DARK_QUERY = '(prefers-color-scheme: dark)';
/** Browser UI colour (address bar, PWA title bar) per theme: the page background. */
export const THEME_COLOR: Record<Theme, string> = { light: '#f4f4f5', dark: '#0c0c0e' };

/**
 * Runs inline in <head> before the first paint, so a dark-mode user never sees a light flash.
 * Keep it dependency-free and in sync with resolve() in lib/theme.ts.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem('${THEME_KEY}');var d=p==='dark'||(p!=='light'&&matchMedia('${DARK_QUERY}').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}})();`;
