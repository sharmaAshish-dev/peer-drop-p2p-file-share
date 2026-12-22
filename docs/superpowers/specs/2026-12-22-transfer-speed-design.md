# Transfer speed: route label and streamed downloads (design)

Date: 2026-12-22 · Status: approved by the owner

## Why

Same Wi-Fi, "direct" link, Chrome receiving: speed starts near 2 MB/s and collapses to KB/s and bytes/s.
A local two-tab test (1 GB, direct, loopback) ran at a steady 25–33 MB/s with no stalls: the ack window was
never full and the send buffer was the only limit. So the protocol is not the cause. Two likely causes, and
the owner believes both apply:

1. **The "direct" link is not local.** 2 MB/s is about a home upload speed. When Chrome's mDNS host
   candidates can't resolve (routers often block it), ICE picks a route out through the router's public
   address or a TURN server, and the upload link becomes the ceiling.
2. **The receiver holds the whole file in RAM** when it can't save to a folder (Chrome on Android, Firefox,
   Safari, and desktop Chrome with "Save to folder" off). Memory pressure slows it down more and more.

## Goals

- Show plainly whether a direct link is local, over the internet, or through TURN, so a slow route is
  explained, not hidden.
- Downloads stop growing in memory: they stream to disk the way Chrome's own downloads do.

## Non-goals

- Forcing a local route (the browser picks the route; the fix there is on the router).
- Resuming interrupted transfers (separate Phase 2 item).
- Safari streaming (unreliable for service-worker streamed downloads; it keeps today's in-memory path).

## Anti-goals

- An unverified file left in Downloads looking finished.
- A download that silently falls back to memory with no sign of it.

## Approaches considered (fix 2)

- **A. Origin-private file system, then save.** Flat memory and verify-before-save, but the file briefly
  takes twice the disk space and there is a final local copy.
- **B. Service-worker stream into the browser's download manager (chosen).** The owner asked for "what Chrome
  does": the file appears in the download bar with progress, as a temporary `.crdownload` until finished.
  Verification is kept by withholding the file's last chunk until the whole-file hash matches; on mismatch
  or disconnect the stream is errored, so the browser marks the download failed and deletes the partial file.

## Design

### Fix 1: route label

From the selected ICE candidate pair (already read in `PeerConn.refreshStats`):

| Condition | Label |
|---|---|
| remote `candidateType === 'relay'` | `Via TURN server` |
| remote address is private (10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10), loopback, or ends in `.local`; or no address and type `host` | `Direct · local network` |
| anything else (public address, or no address and type `srflx`/`prflx`) | `Direct · via internet`, with a warning: "Speed limited by your internet upload. Turning off client isolation on the router allows a local link." |

A pure function `routeOf(candidateType, address)` in `lib/protocol.ts` (unit-tested); the peer card
(`RoomView` telemetry) and the swarm card (`TransferView`) show it.

### Fix 2: streamed downloads

- **When:** download in progress, no folder handle (`dir === null`), a service worker controls the
  scope (`navigator.serviceWorker.ready` within 3 s), browser is not Safari. Otherwise today's in-memory
  path, and the log says which path is used.
- **Per file:** on `file-start` the page opens a `MessageChannel`, sends one port to the service worker
  with `{ id, name, size, type }`, then navigates a hidden iframe to `/__peerdrop/dl/<id>`. The service
  worker answers that request with a `ReadableStream` body, `Content-Disposition: attachment` (RFC 5987
  file name), `Content-Length`, and the declared type.
- **Data:** each in-order chunk is posted to the port (transferred, not copied). Backpressure: the page
  keeps at most ~8 MiB posted but not yet pulled (the service worker reports pulled bytes back) before
  `onChunk` waits, which delays acks and so slows the sender.
- **Verify before finish:** the last chunk of each file is held in the page. On `file-end` with a matching
  hash it is posted with `done`, and the service worker enqueues it and closes the stream. On mismatch,
  cancel, disconnect or protocol error the page posts `abort`, and the service worker calls
  `controller.error()`. The browser then marks the download failed and removes the partial file.
- **Service worker safety:** ids are random 128-bit; an unknown id gets 404; entries are removed when the
  stream ends. Only same-origin requests to `/__peerdrop/dl/` are handled. Nothing is cached.
- **UI:** a streamed file shows as verified when done; its row's "save" action is hidden (it is already
  in Downloads). Drag-out works only for in-memory files, as today.
- Dev mode: the service worker is not registered in development, so dev uses the in-memory path.

### Testing

- Unit: `routeOf` table; the file-name header encoding.
- Browser run (headless Chrome harness): a 1 GB transfer with "Save to folder" off. The receiver's JS heap
  stays flat, the file lands in the download directory, and its SHA-256 matches. A run with a corrupted
  hash produces a failed download with no file left behind.

## Left to the builder

CSS for the warning line; exact log wording; the 8 MiB backpressure figure may be tuned after measuring.
