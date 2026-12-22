import { b64uEncode, contentDisposition } from './protocol';

/** Bytes posted to the service worker but not yet consumed by the browser before write() waits. */
const WINDOW = 8 * 1024 * 1024;

function timeout(ms: number): Promise<null> {
  return new Promise((r) => setTimeout(() => r(null), ms));
}

/**
 * True when a received file can stream to the browser's download manager through the service
 * worker: not Safari, and a worker is active within 3 s (it never is in dev, nor on some first visits).
 */
export async function canStreamDownloads(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  const ua = navigator.userAgent;
  if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|Firefox\//.test(ua)) return false;
  if (!(await navigator.serviceWorker.getRegistration())) return false; // dev: none registered, don't wait 3 s
  const reg = await Promise.race([navigator.serviceWorker.ready, timeout(3000)]);
  return !!reg?.active;
}

export interface StreamSink {
  /** Resolves once fewer than 8 MiB are in flight; rejects if the download was aborted or cancelled. */
  write(data: Uint8Array): Promise<void>;
  /** Ends the download with an optional last chunk. Resolves once the browser has read it all; rejects if it cancelled or the stream was lost. */
  finish(last: Uint8Array | null): Promise<void>;
  /** Fails the download: the browser discards the partial file. */
  abort(): void;
}

/** A fresh ArrayBuffer of exactly the view's bytes, safe to transfer without detaching the caller's buffer. */
const own = (u8: Uint8Array) => u8.slice().buffer;

/** Starts a browser download of `meta.name` and returns the sink that feeds it. Call after canStreamDownloads(). */
export async function openStreamDownload(meta: { name: string; size: number; type: string }): Promise<StreamSink> {
  const sw = (await navigator.serviceWorker.ready).active;
  if (!sw) throw new Error('no active service worker');
  const id = b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const { port1, port2 } = new MessageChannel();

  let sent = 0;
  let pulled = 0;
  let finished = false; // finish() called
  let settled = false; // the browser read it all, or it was cancelled, aborted or lost: pings stop, the port closes
  let failed: Error | null = null; // aborted here, cancelled in the browser, or lost
  let missed = 0; // pings sent since the worker last said anything on the port
  let waiters: (() => void)[] = [];
  const wake = () => {
    const w = waiters;
    waiters = [];
    w.forEach((f) => f());
  };

  // The worker answers { pulled: 0 } once it has the entry, so the iframe below can't beat it there.
  const registered = new Promise<true>((resolve) => {
    port1.onmessage = ({ data }) => {
      missed = 0;
      if (typeof data?.pulled === 'number') pulled = data.pulled;
      if (data?.cancel) settle(new Error('download cancelled'));
      if (data?.closed) settle(null);
      resolve(true);
      wake();
    };
  });
  sw.postMessage({ type: 'peerdrop-dl', id, size: meta.size, mime: meta.type, disposition: contentDisposition(meta.name) }, [port2]);
  if (!(await Promise.race([registered, timeout(3000)]))) {
    port1.close();
    throw new Error('service worker did not answer');
  }

  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  iframe.src = `/__peerdrop/dl/${id}`;
  document.body.appendChild(iframe);
  // Chrome may stop an idle worker mid-download; any message event keeps it alive. The worker
  // answers { alive: true } on the port while it holds the stream; 3 unanswered pings in a row
  // mean it was restarted or the iframe's fetch never reached it, so fail rather than let write()
  // hang. Counted in pings, not time: a hidden tab's timers can be throttled to once a minute.
  const ping = setInterval(() => {
    if (missed >= 3) {
      port1.postMessage({ abort: true });
      settle(new Error('download stalled: service worker lost the stream'));
    } else {
      missed++;
      sw.postMessage({ type: 'peerdrop-ping', id });
    }
  }, 10_000);

  let done!: (err: Error | null) => void;
  const result = new Promise<void>((resolve, reject) => (done = (err) => (err ? reject(err) : resolve())));
  result.catch(() => {}); // only finish() hands it out

  function settle(err: Error | null) {
    if (settled) return;
    settled = true;
    failed ??= err;
    clearInterval(ping);
    port1.close();
    setTimeout(() => iframe.remove(), 60_000);
    wake();
    done(failed);
  }

  return {
    async write(data) {
      if (failed) throw failed;
      if (finished || settled) throw new Error('download already finished');
      const buf = own(data);
      sent += buf.byteLength;
      port1.postMessage({ chunk: buf }, [buf]);
      while (!settled && sent - pulled >= WINDOW) await new Promise<void>((r) => waiters.push(r));
      if (failed) throw failed;
    },
    finish(last) {
      if (finished || settled) return result;
      finished = true;
      const chunk = last && own(last);
      port1.postMessage(chunk ? { done: true, chunk } : { done: true }, chunk ? [chunk] : []);
      return result; // keeps pinging until the worker reports the browser read it all
    },
    abort() {
      if (settled) return;
      port1.postMessage({ abort: true });
      settle(new Error('download aborted'));
    },
  };
}
