// Abuse controls for the signaling/relay socket: origin allow-list, client IP, per-IP limits.
import type { IncomingMessage } from 'node:http';

/**
 * Browsers don't apply CORS to WebSockets, so without this any website could drive our
 * signaling server and use the relay as free bandwidth. Same-origin by default; set
 * ALLOWED_ORIGINS (comma-separated, e.g. https://peerdrop.example) to allow others.
 * Requests without an Origin header (non-browser clients) can forge it anyway, so they are
 * left to the per-IP and per-socket limits instead.
 */
export function isOriginAllowed(origin: string | undefined, host: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (allowed.length) return allowed.includes(url.origin);
  return !!host && url.host === host;
}

export function parseOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        return new URL(s).origin;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}

/** Client IP. X-Forwarded-For is only trusted behind a known proxy (TRUST_PROXY=1), else it is spoofable. */
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Caps concurrent sockets per IP so per-socket rate limits can't be multiplied away. */
export class ConnectionLimiter {
  private counts = new Map<string, number>();
  constructor(private max: number) {}
  tryAcquire(ip: string): boolean {
    const n = this.counts.get(ip) ?? 0;
    if (n >= this.max) return false;
    this.counts.set(ip, n + 1);
    return true;
  }
  release(ip: string) {
    const n = (this.counts.get(ip) ?? 1) - 1;
    if (n <= 0) this.counts.delete(ip);
    else this.counts.set(ip, n);
  }
  get size() {
    return this.counts.size;
  }
}

/** Byte budget for relayed traffic: `capacity` burst, refilled at `perSecond`. */
export class ByteBudget {
  private tokens: number;
  private last = Date.now();
  constructor(private capacity: number, private perSecond: number) {
    this.tokens = capacity;
  }
  take(bytes: number): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < bytes) return false;
    this.tokens -= bytes;
    return true;
  }
}
