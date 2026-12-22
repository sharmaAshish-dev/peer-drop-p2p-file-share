# PeerDrop: peer-to-peer file transfer (plan)

## 1. Approaches compared

| | Cloud upload services | Live browser-to-browser tools |
|---|---|---|
| Model | Upload to a server, recipient downloads later | Files stream directly while the sender's tab stays open |
| Transport | HTTPS upload to storage | WebRTC DataChannel, WebSocket signaling, relay fallback |
| Strengths | Asynchronous, messages, expiry, polished UI | No size limit, nothing stored, fast on a LAN |
| Gaps | Size caps, files sit on someone else's server | Link alone grants access, one-way, no messages, no file picking |

PeerDrop takes the live peer-to-peer model and adds what it usually lacks: passwords, many receivers,
choosing files, messages, verified integrity and a clear live dashboard.

## 2. PeerDrop MVP (built, see README.md)

Architecture: Next.js 16 (App Router) behind a custom Node server that also runs Socket.IO signaling and the
encrypted relay. Motion handles animation, and Firebase Firestore (optional) holds room metadata. The signaling
contract keeps PeerDrop's event names (`createRoom` / `joinRoom` / `signal` / `peerJoined` / `peerLeft`).
The UI follows the "Kinetic Grid" design: Session Room, Live Transfer, Peer Swarm and Node Settings.

Verified end-to-end in Chrome (2026-12-04): byte-exact SHA-256 over direct WebRTC and over the relay, wrong
and right password, chat, kick, multiple receivers at once, and session history.

1. **Send**: drag and drop files or whole folders, optional message, get a link and a QR code.
2. **P2P transport**: WebRTC DataChannel, STUN by default and TURN from env vars, with backpressure via `bufferedAmountLowThreshold`.
3. **End-to-end encryption on top of DTLS**: an AES-GCM 256 key lives in the URL `#fragment`, which never reaches the server. Each chunk is encrypted with its file and chunk index in the IV/AAD, so a hostile signaling server can't read, tamper with or reorder data.
4. **Optional password**: key = HKDF(fragment key, PBKDF2(password)), so a leaked link alone isn't enough.
5. **Relay fallback**: if P2P doesn't connect in about 8 s, chunks go through the server's WebSocket. They stay encrypted, so the server only sees ciphertext.
6. **Many receivers at once**: each receiver gets its own peer connection.
7. **The receiver chooses**: it sees the manifest (names, sizes, message) and downloads all files or only some.
8. **Stream to disk**: into a chosen folder with the File System Access API (Chromium, "save to folder"); otherwise streamed through the service worker into the browser's download manager, each file finishing only after its hash verifies. In-memory Blob only on Safari or with no active service worker.
9. **Two-way text**: a quick text/notes channel between sender and receivers.
10. **Live progress**: speed, ETA, connection type (direct or relay) and peer count, with a wake lock during transfers.

## 3. Roadmap

**Phase 2: reliability**
- Resume interrupted transfers (chunk bitmap and a reconnect token).
- Done: service-worker streaming download into the browser's download manager (no RAM ceiling); Safari keeps the in-memory download. See the [design](docs/superpowers/specs/2026-12-22-transfer-speed-design.md).
- Done (0.1.0): per-file SHA-256 manifest and a "verified" badge.
- Parallel DataChannels to saturate LAN links.

**Phase 3: usefulness**
- LAN discovery: devices on the same network/IP see each other ("nearby devices", AirDrop-style).
- Receiver to sender uploads (bidirectional rooms, a "request files" link).
- Clipboard/image paste and screenshots straight into a share.
- Zip-on-the-fly downloads of folders, preserving the tree.
- Burn after N downloads, scheduled expiry, and one-time links.

**Phase 4: async without a cloud**
- "Seeder" mode: an optional always-on peer (home server/NAS/CLI) that holds the encrypted bytes, so the sender can close the tab: asynchronous delivery without trusting a provider.
- WebTorrent-style swarming: receivers re-share chunks to each other for 1→N fan-out.
- CLI and PWA share target ("Share to PeerDrop" from the phone share sheet).

**Phase 5: trust and operations**
- Safety words: show a short code derived from both DTLS fingerprints so users can compare it out-of-band.
- Rate limits, TURN credential minting (time-limited HMAC), metrics without content.
