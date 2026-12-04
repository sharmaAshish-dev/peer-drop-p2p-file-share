// Set at build time from package.json (see next.config.ts).
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0';
export const RELEASE_URL = `https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/releases/tag/v${APP_VERSION}`;
