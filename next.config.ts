import { readFileSync } from 'node:fs';
import type { NextConfig } from 'next';

// Only the version string reaches the browser, not the rest of package.json.
const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

const dev = process.env.NODE_ENV !== 'production';

// connect-src 'self' is the important one here: it stops an injected script from sending the
// share key (URL #fragment) or file data to another server. 'self' also covers same-host ws/wss.
// script-src keeps 'unsafe-inline' because Next's inline bootstrap scripts need it unless every
// page renders dynamically with per-request nonces (tracked as a follow-up in README).
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'", // Motion animates via inline styles
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const securityHeaders = [
  // The share key lives in the URL #fragment, which browsers never send; no-referrer is belt and braces.
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Content-Security-Policy', value: csp },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  // Only meaningful over HTTPS, which production requires anyway (WebCrypto needs a secure context).
  ...(dev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_APP_VERSION: version },
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // Browsers must always fetch the latest service worker, or a fix could never reach installed apps.
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] },
    ];
  },
};

export default nextConfig;
