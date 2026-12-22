# Transfer speed: route label and streamed downloads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show whether a direct link is local, over the internet, or via TURN; and stream downloads to disk through the browser's download manager instead of holding them in memory.

**Architecture:** A pure `routeOf()` classifies the selected ICE pair and the two peer cards render it. A new `lib/stream-download.ts` opens a `MessageChannel` to the service worker per file; `public/sw.js` answers `/__peerdrop/dl/<id>` with a `ReadableStream` the page feeds. The engine withholds each file's last chunk until the hash verifies, then finishes the stream, or errors it so the browser discards the partial download.

**Tech Stack:** TypeScript, Next.js 16, plain-JS service worker, `node:test` via `tsx`, puppeteer-core (scratchpad harness only, not a project dependency).

**Spec:** `docs/superpowers/specs/2026-12-22-transfer-speed-design.md`

## Global Constraints

- No new project dependencies.
- Labels, verbatim: `Via TURN server`, `Direct · local network`, `Direct · via internet`; warning: "Speed limited by your internet upload. Turning off client isolation on the router allows a local link."
- Private ranges: 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10, loopback, `*.local`.
- Streaming only when: no folder handle, service worker ready within 3 s, not Safari. Otherwise in-memory, and the log says which path.
- Backpressure ceiling: ~8 MiB posted but not pulled.
- Download URL prefix `/__peerdrop/dl/<id>`, id = random 128-bit (b64url). Unknown id → 404. Nothing cached.
- Service worker registers in production only, so dev uses the in-memory path.
- Checks: `npm run typecheck && npm test && npm run build`.

## Review Focus

- **Zero-byte file:** there is no last chunk to withhold. Expect the stream to finish empty after the hash verifies (Task 4 test).
- **Sender disconnects mid-file:** expect the browser download to end "Failed" with no file left (Task 4, `abortDownload` aborts the sink; Task 5 browser check).
- **File names with quotes, slashes, non-ASCII or emoji:** expect a safe ASCII `filename=` fallback plus an exact `filename*=UTF-8''…` (Task 1 test).
- **Service worker not yet active on a first visit:** expect a wait on `ready` for up to 3 s, then in-memory with a log line, never a hung download (Task 3 `canStreamDownloads` timeout).
- **IPv6 link-local with a zone id (`fe80::1%en0`), and an mDNS `.local` name with no IP:** expect `local` (Task 1 test).

---

### Task 1: `routeOf` and `contentDisposition` helpers

**Files:**
- Modify: `lib/protocol.ts`
- Test: `test/protocol.test.ts`

**Interfaces:**
- Produces: `export type Route = 'local' | 'internet' | 'turn' | null;`
  `export function routeOf(candidateType: string | null, address: string | null): Route` (null when both args are null)
  `export function contentDisposition(name: string): string`

- [ ] **Step 1: Write failing tests**

```ts
test('routeOf classifies the selected candidate', () => {
  assert.equal(routeOf('relay', '203.0.113.9'), 'turn');
  for (const a of ['192.168.1.4', '10.0.0.2', '172.20.1.1', '169.254.3.3', '127.0.0.1', 'fe80::1%en0', 'fd12::3', '::1', 'abc-123.local'])
    assert.equal(routeOf('host', a), 'local', a);
  assert.equal(routeOf('prflx', '192.168.1.9'), 'local');
  assert.equal(routeOf('srflx', '203.0.113.9'), 'internet');
  assert.equal(routeOf('host', '172.32.0.1'), 'internet');
  assert.equal(routeOf('host', null), 'local');
  assert.equal(routeOf('srflx', null), 'internet');
  assert.equal(routeOf(null, null), null);
});

test('contentDisposition is header-safe and keeps the exact UTF-8 name', () => {
  assert.equal(contentDisposition('a.txt'), `attachment; filename="a.txt"; filename*=UTF-8''a.txt`);
  const name = 'ré"sumé/\\😀.pdf';
  const h = contentDisposition(name);
  const fallback = /filename="([^"]*)"/.exec(h)![1]!;
  assert.match(fallback, /^[\x20-\x7e]+$/);
  assert.doesNotMatch(fallback, /[\\/]/);
  assert.match(h.split("UTF-8''")[1]!, /^[A-Za-z0-9%._~!$&+,;=:@-]+$/);
  assert.equal(decodeURIComponent(h.split("UTF-8''")[1]!), name);
});
```

- [ ] **Step 2: Run** `npm test` → FAIL (`routeOf` not exported).
- [ ] **Step 3: Implement** both in `lib/protocol.ts`. `contentDisposition`: ASCII fallback replaces non-printable-ASCII, `"`, `\`, `/` with `_`; `filename*` uses `encodeURIComponent` plus percent-escaping `'()*`.
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add routeOf and contentDisposition helpers" -- lib/protocol.ts test/protocol.test.ts`

### Task 2: Route label on the peer cards

**Files:**
- Modify: `components/RoomView.tsx` (`PeerTelemetry`, line ~291), `components/TransferView.tsx` (line ~120), `app/globals.css` (one warning style)

**Interfaces:**
- Consumes: `routeOf(p.candidateType, p.ip)` from Task 1.

- [ ] **Step 1:** In `PeerTelemetry`, replace `Direct: ${p.candidateType ?? 'p2p'}` with the label for `routeOf(...)` (`turn` → `Via TURN server`, `local` → `Direct · local network`, `internet` → `Direct · via internet`, `null` → `Direct`). When `internet`, render the warning sentence beneath in a `k-warn` small line.
- [ ] **Step 2:** In `TransferView`, append the same label after the IP text, replacing `· ${p.candidateType}`.
- [ ] **Step 3: Run** `npm run typecheck` → no errors.
- [ ] **Step 4: Commit** `git commit -m "Show whether a direct link is local, via internet or via TURN" -- components/RoomView.tsx components/TransferView.tsx app/globals.css`

### Task 3: Service-worker download stream

**Files:**
- Modify: `public/sw.js`
- Create: `lib/stream-download.ts`

**Interfaces:**
- Produces (page side, `lib/stream-download.ts`):
  `export async function canStreamDownloads(): Promise<boolean>`: false on Safari (UA has `Safari/` and no `Chrome/`/`Chromium/`/`Edg/`/`Firefox/`), without `serviceWorker`, or when `navigator.serviceWorker.ready` doesn't resolve with an active worker within 3000 ms.
  `export interface StreamSink { write(data: Uint8Array): Promise<void>; finish(last: Uint8Array | null): void; abort(): void; }`
  `export async function openStreamDownload(meta: { name: string; size: number; type: string }): Promise<StreamSink>`
- Message protocol (page → SW on `registration.active.postMessage`, with the port transferred): `{ type: 'peerdrop-dl', id, size, mime, disposition }` where `disposition = contentDisposition(name)`.
  Page → SW on the port: `{ chunk: ArrayBuffer }` (transferred), `{ done: true, chunk?: ArrayBuffer }`, `{ abort: true }`.
  SW → page on the port: `{ pulled: number }` (cumulative bytes handed to the stream).

- [ ] **Step 1:** `sw.js`: keep a `Map<id, {port, size, mime, disposition}>`. On a `peerdrop-dl` message, store it. In `fetch`, before the existing branches, handle same-origin `GET /__peerdrop/dl/<id>`: unknown id → `new Response(null, { status: 404 })`. Otherwise delete the entry and respond with a `ReadableStream` whose `start` sets `port.onmessage` to enqueue chunks and report `{ pulled }`, `done` → enqueue the optional last chunk and `close()`, `abort` → `controller.error(new Error('aborted'))`. Response headers: `Content-Type: mime`, `Content-Length: size`, `Content-Disposition: disposition`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
- [ ] **Step 2:** `stream-download.ts`: `openStreamDownload` makes a b64url 16-byte id, posts the port, then appends a hidden `<iframe src="/__peerdrop/dl/<id>">` (removed 60 s after `finish`/`abort`). `write` posts with the buffer transferred (copy into a fresh `ArrayBuffer` first if `data` is a view onto a larger buffer) and resolves only once `sent - pulled < 8 * 1024 * 1024`, waking on `pulled` messages.
- [ ] **Step 3: Run** `npm run typecheck` → no errors.
- [ ] **Step 4: Commit** `git commit -m "Service worker: stream downloads into the browser's download manager" -- public/sw.js lib/stream-download.ts`

### Task 4: Engine streams downloads and withholds the last chunk until verified

**Files:**
- Modify: `lib/engine.ts` (`Download`, `startDownload`, `onFileStart`, `onChunk`, `onFileEnd`, `abortDownload`), `components/RoomView.tsx` (guest rows: save button only when `e.fileUrls.has(idx)`)
- Test: `test/engine.test.ts`

**Interfaces:**
- Consumes: `canStreamDownloads`, `openStreamDownload`, `StreamSink` from Task 3.
- `Download` gains `stream: boolean`; `Download.current` gains `sink: HeldSink | null`.
- New export in `lib/engine.ts`: `export class HeldSink` wrapping a `StreamSink`. `push(data: Uint8Array): Promise<void>` writes the previously held chunk and holds `data`; `finish(): void` calls `sink.finish(held)`; `abort(): void` calls `sink.abort()`.

- [ ] **Step 1: Write failing tests** in `test/engine.test.ts` with a fake sink that records calls:

```ts
test('HeldSink withholds the last chunk until finish', async () => {
  const log: string[] = [];
  const fake = { write: async (d: Uint8Array) => void log.push(`w${d[0]}`), finish: (l: Uint8Array | null) => void log.push(`f${l?.[0] ?? '-'}`), abort: () => void log.push('a') };
  const h = new HeldSink(fake);
  await h.push(Uint8Array.of(1)); await h.push(Uint8Array.of(2)); await h.push(Uint8Array.of(3));
  assert.deepEqual(log, ['w1', 'w2']);
  h.finish();
  assert.deepEqual(log, ['w1', 'w2', 'f3']);
});
test('HeldSink on an empty file finishes with nothing; abort never finishes', async () => {
  const log: string[] = [];
  const fake = { write: async () => void log.push('w'), finish: (l: Uint8Array | null) => void log.push(`f${l ? 'x' : '-'}`), abort: () => void log.push('a') };
  new HeldSink(fake).finish();
  const h = new HeldSink(fake); await h.push(Uint8Array.of(9)); h.abort();
  assert.deepEqual(log, ['f-', 'a']);
});
```

- [ ] **Step 2: Run** `npm test` → FAIL (`HeldSink` not exported).
- [ ] **Step 3: Implement** `HeldSink`, then wire it in. `startDownload`: when no `dir`, `stream = await canStreamDownloads()`; the log line says `streaming to Downloads` / `streaming to folder` / `buffering in memory`. `onFileStart`: when `stream`, `sink = new HeldSink(await openStreamDownload(meta))` and `parts = null`. `onChunk`: `await sink.push(data)` before hashing. `onFileEnd`: `ok` → `sink.finish()`, else `sink.abort()`; no blob or URL for streamed files. `abortDownload`: `d.current?.sink?.abort()`.
- [ ] **Step 4:** In `RoomView` `ManifestTable`, add an optional `savable?: boolean` to `Row` and render the save button only when `r.savable !== false`; guest rows set `savable: e.fileUrls.has(f.idx)`.
- [ ] **Step 5: Run** `npm run typecheck && npm test` → PASS.
- [ ] **Step 6: Commit** `git commit -m "Stream downloads to disk and finish each file only after its hash verifies" -- lib/engine.ts components/RoomView.tsx test/engine.test.ts`

### Task 5: Browser verification and docs

**Files:**
- Modify: `CHANGELOG.md` (Unreleased: Added route label; Changed downloads stream to the download manager), `README.md` ("Downloads" bullet), `PLAN.md` (mark the Phase 2 streaming item done, linking the spec)
- Harness (scratchpad, not committed): `run.mjs` extended to set `Browser.setDownloadBehavior` to a temp dir and to sample the receiver's `performance.memory.usedJSHeapSize`.

- [ ] **Step 1:** `npm run build && PORT=3000 npm start`, then run the harness with a 1 GB random file. Expected: receiver heap stays under 300 MB throughout; the downloaded file's `shasum -a 256` equals the source's; the log shows `streaming to Downloads`.
- [ ] **Step 2:** Corrupted run: in the receiver page, after the manifest arrives and before starting, set `__peerDropEngine.manifest[0].hash = '00'.repeat(32)` so verification fails. Expected: no completed file in the download dir (a `.crdownload` may appear and is then removed), and the row shows a mismatch.
- [ ] **Step 3:** Disconnect run: close the sender page mid-transfer. Expected: no completed file in the download dir.
- [ ] **Step 4: Run** `npm run typecheck && npm test && npm run build` → all pass.
- [ ] **Step 5:** Update the docs, then commit: `git commit -m "Docs: route label and streamed downloads" -- CHANGELOG.md README.md PLAN.md`
