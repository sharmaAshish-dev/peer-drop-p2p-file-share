# Contributing to PeerDrop

Thanks for helping. Bug reports, fixes, docs and ideas are all welcome. By taking part you agree to
follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Don't open an issue; follow [SECURITY.md](SECURITY.md) instead.

## Getting started

Requirements: Node.js 20.9 or newer (CI uses 22).

```bash
git clone https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share.git
cd peer-drop-p2p-file-share
npm install
npm run dev        # http://localhost:3000
```

Firebase is optional. Without credentials, room metadata is kept in memory, which is fine for
development. To test against Firestore, copy `.env.example` to `.env` and set
`FIREBASE_SERVICE_ACCOUNT_PATH`. Never commit `.env` or a service-account file; both are git-ignored.

To try a transfer, open the app in two browser windows (or a normal and a private window): send in
one, open the share link in the other. Phones on your network need HTTPS (see the README).

## Before you open a pull request

Run the same checks as CI:

```bash
npm run typecheck
npm test
npm run build
```

- Keep pull requests focused: one change or fix per PR.
- Add or update tests for behavior you change. Tests use the built-in `node:test` runner and live
  in `test/`.
- Update the README or the relevant doc when you change how something works or is configured.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md).

## Where things live

| Path | What it does |
|---|---|
| `lib/protocol.ts` | Crypto (key derivation, AES-GCM), wire format, chunk hashing, path sanitizing |
| `lib/engine.ts` | Client engine: WebRTC peers, relay fallback, transfers, telemetry |
| `components/` | UI (Session Room, Live Transfer, Peer Swarm, Node Settings) |
| `server/` | Custom Node server: Next.js, Socket.IO signaling, relay, abuse controls |
| `server/rooms/` | Room lifecycle and the metadata store (Firestore or in-memory) |
| `shared/events.ts` | Typed Socket.IO contract shared by client and server |

## Changes that need extra care

These areas protect users' files. Changes to them need tests that cover the failure cases, and a
note in the PR explaining the security impact:

- `lib/protocol.ts`: key derivation, encryption, frame format. Changing the format or key
  derivation breaks links created by older versions; say so in the PR.
- The receive path in `lib/engine.ts`: sizes, ordering, hashing, writing files to disk.
- `server/access.ts` and the relay and validation code in `server/rooms/handlers.ts`.

## Commit messages

Short imperative summary (`Add resume for interrupted transfers`, `Fix relay budget on reconnect`),
then a blank line and any detail worth keeping. Reference issues as `#123`.

## Reporting bugs and requesting features

Use the issue templates. For bugs, include your browser and OS, whether the link was direct
(`WEBRTC / UDP`) or relayed (`RELAY / WSS`), and the relevant lines from the in-app log (it can be
exported from **Node Settings → Connection log → Export**). Remove share links and file names you
don't want public before posting.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
