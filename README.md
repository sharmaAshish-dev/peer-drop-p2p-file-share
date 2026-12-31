# PeerDrop

[![CI](https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/actions/workflows/ci.yml/badge.svg)](https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/sharmaAshish-dev/peer-drop-p2p-file-share)

Peer-to-peer, end-to-end encrypted file transfer in the browser: files stream directly between
devices, with passwords, many receivers at once, an encrypted relay fallback and
a live telemetry dashboard (the "Kinetic Grid" design).

- **Stack:** Next.js 16 (App Router) + a custom Node server (Socket.IO signaling and relay) + Motion for animation.
- **Metadata:** Firebase Firestore (optional; in-memory if not configured).
- **Plan and roadmap:** [PLAN.md](PLAN.md)

## Run it

```bash
npm install
cp .env.example .env     # optional: add Firebase / TURN settings
npm run dev              # http://localhost:3000
npm test                 # protocol + server integration tests
npm run build && npm start
```

Open the app, drop files and click **Open session**, then share the link or QR code. The sender's tab
must stay open: files stream directly from it and are never stored on the server.

> WebRTC and WebCrypto need a **secure context**. `localhost` works. For phones on your LAN or a
> deployment, serve over HTTPS: set `TLS_CERT` and `TLS_KEY` (e.g. from `mkcert`) or put PeerDrop behind a TLS proxy.

## How it works

```
sender browser ──Socket.IO (signaling only)── Node server ──── receiver browser
      │                                                              │
      └──────── WebRTC DataChannel (direct P2P, DTLS) ───────────────┘
                 fallback: encrypted frames relayed through Socket.IO
```

- **End-to-end encryption.** A random 256-bit secret lives in the link's `#fragment` (browsers never send it to servers).
  Every frame is AES-256-GCM sealed. With a password, the key is `HKDF(secret ‖ PBKDF2(password))`.
  The server, the relay and Firestore only ever see ciphertext.
- **Transfer.** 64 KiB chunks with an ack window and DataChannel backpressure. Each file is verified with a
  chunk-tree SHA-256 (SHA-256 over per-chunk SHA-256s), checked before the "verified" badge appears.
- **Relay fallback.** If no direct path appears in 8 s (or a receiver disables direct P2P), frames go through the
  server, still encrypted. The direct attempt keeps going, and the transfer moves onto it as soon as it connects.
- **Downloads.** Three paths, and the log says which one a transfer uses. With "Save to folder" on, Chromium
  streams straight into the chosen folder (File System Access API). Otherwise the service worker streams each
  file into the browser's download manager, so memory stays flat; the file finishes only after its hash
  verifies, and fails with no partial file left on a mismatch, cancel or lost connection. Safari, and any
  browser without an active service worker (dev mode, some first visits), buffers in memory and saves each file.

## Firebase (metadata store)

Set `FIREBASE_SERVICE_ACCOUNT_PATH` (or `GOOGLE_APPLICATION_CREDENTIALS`) in `.env`. PeerDrop writes one
document per session to the `rooms` collection:

| field | meaning |
|---|---|
| `roomCode`, `status` (`waiting`/`active`/`closed`/`expired`) | session lifecycle |
| `ownerHash` | SHA-256 of a random per-browser token; powers "Recent sessions" |
| `fileCount`, `totalBytes` | sizes only |
| `manifestCipher` | file list **encrypted with the link key**; cleared when the session closes |
| `peersServed`, `completedTransfers`, `bytesTransferred`, `relayTransfers` | stats |
| `createdAt`, `updatedAt`, `closedAt`, `purgeAt` | timestamps; add a Firestore **TTL policy on `purgeAt`** to auto-delete after 30 days |

Every query is single-field, so no composite indexes are needed. A sweep every 5 minutes marks rooms orphaned by a crash as `expired`.

**Never commit the service-account JSON or `.env`.** The `.gitignore` here covers both. Inline comments
are not supported in `.gitignore`, so a line like `.env # secret` does not ignore `.env`.

## Drag and drop

- **Add files:** drop files or whole folders anywhere on the page (the overlay shows the item count), click the drop zone to browse, or paste copied files and screenshots with ⌘/Ctrl+V. Exact duplicates are skipped. Files dropped into a live session reach connected receivers immediately.
- **Set transfer order:** before sharing, drag a file by its grip handle (or use its ↑/↓ buttons) to reorder. Receivers get files in that order.
- **Drag files out:** receivers can drag any verified file from the list straight to the desktop or a folder (Chromium browsers).
- **Receivers are protected:** a file accidentally dropped on a receiving page is blocked and explained, instead of the browser opening it and interrupting the transfer.

## Deploying to production

One command installs PeerDrop on a Linux server (PM2, nginx and HTTPS for your subdomain), and the same
command upgrades it later:

```bash
curl -fsSL https://raw.githubusercontent.com/sharmaAshish-dev/peer-drop-p2p-file-share/main/setup.sh | bash -s -- peerdrop.example.com
```

Or from a checkout: `./setup.sh peerdrop.example.com`. Details, options and the manual route:
**[docs/DEPLOY.md](docs/DEPLOY.md)**.

- **HTTPS is required.** WebCrypto and WebRTC need a secure context. Terminate TLS at a proxy (set `TRUST_PROXY=1`) or set `TLS_CERT`/`TLS_KEY`. Production responses send HSTS.
- **Run one instance** (or use sticky sessions with a Socket.IO Redis adapter). Live room membership lives in memory, so a restart or deploy ends active sessions. Clients are told ("server restarted").
- **Abuse controls** (see `.env.example`): same-origin WebSocket check (`ALLOWED_ORIGINS`), per-IP socket cap, per-socket relay byte budget, and per-socket rate limits on room, signal and metadata events. Peers that join with only the room code but can't prove they hold the key are dropped after 20 s.
- **Firestore:** deploy `firestore.rules` (deny-all for clients; the server uses the Admin SDK) and add a TTL policy on `rooms.purgeAt`.
- **Health:** `GET /healthz` returns JSON (`store`, live `rooms`, `sockets`, `uptimeSec`).
- **CI:** `.github/workflows/ci.yml` runs audit, type-check, tests and build.
- **Known follow-up:** `script-src` still allows `'unsafe-inline'` (Next's inline bootstrap). Moving to per-request nonces removes it.

## Settings, console and shortcuts

- **Settings tab:** direct P2P on/off, auto-fallback, max receivers, parallel streams, upload cap, display name,
  regenerate keys (new link; old one dies), flush peers.
- **Console** (`SYSTEM_LOG_STREAM` prompt): `help`, `peers`, `say <text>`, `pause`, `resume`, `cancel`,
  `kick <id>`, `relay <id>`, `ping`, `whoami`, `clear`.
- **Layout:** a web app with a sidebar and page header from 960 px wide; a phone app view with bottom navigation below that.
- **Deep links:** the current view is in `?view=` (back/forward and refresh keep it). Keys `1`–`4` switch views.
- **Dark mode:** follows the device setting; the sun/moon button in the header switches it, and Node Settings
  offers System, Light or Dark (saved in the browser).
- **Install as an app (PWA):** Chrome and Edge offer INSTALL in Node Settings; on iPhone and iPad use Safari's
  Share → Add to Home Screen. The installed app opens in its own window and loads without a connection (transfers
  still need one). The service worker (`public/sw.js`) caches only the app page and build assets.

## Project layout

```
server/index.ts           Node entry: Next + Socket.IO on one port, orphan sweep
server/rooms/handlers.ts  room lifecycle, signaling, relay, kick, metadata, history (+ rate limits)
server/rooms/store.ts     RoomStore: Firestore and in-memory implementations
server/firebase.ts        optional firebase-admin init
shared/events.ts          typed Socket.IO contract (shared by client and server)
lib/protocol.ts           crypto, frame format, chunk hashing, path sanitising
lib/engine.ts             client engine: WebRTC peers, relay, transfers, telemetry, console
components/*              Kinetic Grid UI (Rooms, Transfer, Swarm, Settings) with Motion
test/*                    node:test suites
```

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and where things
live, and please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Notable changes are listed in the
[CHANGELOG](CHANGELOG.md).

## Security

Please report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), which also
explains what PeerDrop does and doesn't protect against.

## License

[MIT](LICENSE)
