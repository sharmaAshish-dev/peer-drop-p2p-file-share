# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- `setup.sh`: one command that installs PeerDrop on a server the first time (code, `.env`, PM2, build,
  nginx and HTTPS for a subdomain, health check) and upgrades it on every later run. Works from a checkout
  or as `curl … | bash`, and refuses to start a second copy if PeerDrop already runs elsewhere.
- Peer cards show how a direct link runs: `Direct · local network`, `Direct · via internet` or
  `Via TURN server`. An internet link adds a note that its speed is limited by your internet upload, and
  that turning off client isolation on the router allows a local link.

### Changed
- `scripts/setup-nginx.sh` runs as root without `sudo`, and uses `sudo` only for other users.
- Downloads that don't go to a chosen folder now stream into the browser's download manager, so memory
  stays flat however large the file. A file finishes downloading only after its hash verifies; a
  mismatch, a cancel or a lost connection fails the download and leaves no partial file. Safari keeps
  the in-memory download, and the log says which path a transfer uses.

## [0.2.0] - 2026-12-05

### Added
- Dark mode. It follows the device setting by default; a header button switches it, and Node Settings
  offers System, Light or Dark. The choice is applied before the first paint, so there is no flash.
- Installable app (PWA): web app manifest, home-screen icons, and a service worker that lets the app
  open without a connection. Node Settings shows an Install button where the browser supports it, and
  Add to Home Screen instructions on iOS.

## [0.1.2] - 2026-12-05

### Added
- The app version is shown in the sidebar footer and in Node Settings, linking to its release notes.

## [0.1.1] - 2026-12-05

### Added
- License, code of conduct, contributing guide, security policy, issue and pull request templates,
  and Dependabot configuration.
- PM2 support: `ecosystem.config.cjs` (single instance, graceful shutdown, loopback bind),
  `scripts/deploy.sh` for updates, `scripts/setup-nginx.sh` to serve a subdomain through nginx
  with HTTPS on a server shared with other sites, and a deployment guide in `docs/DEPLOY.md`.
  The PM2 port comes from `.env` and defaults to 3750.

### Changed
- CI uses `actions/checkout@v7` and `actions/setup-node@v7`.

### Fixed
- A transfer that fell back to the relay stayed there even when a direct path appeared seconds
  later (common on busy Wi-Fi). The direct attempt now keeps going and the link moves to it
  mid-transfer, without reordering frames.
- Sending no longer polls on a timer, so a sender tab in the background (where browsers throttle
  timers to about once a second) keeps full speed.
- The progress bar showed `0 B` instead of the amount transferred.
- `tsx` is now a runtime dependency, so production installs without dev dependencies can start.

## [0.1.0] - 2026-12-04

First public release.

### Added
- Browser-to-browser file transfer over WebRTC DataChannels, with an end-to-end encrypted WebSocket
  relay fallback when no direct path is found.
- AES-256-GCM encryption of every frame, with the key carried only in the share link's `#fragment`;
  optional password.
- Multiple receivers per session, file selection, an encrypted message, and SHA-256 chunk-tree
  verification of every file.
- Drag and drop of files and folders, paste to add, drag to reorder, and dragging received files
  out to the desktop (Chromium).
- Live dashboard: Session Room, Live Transfer, Peer Swarm and Node Settings, as a desktop web app
  with a phone layout.
- Optional Firestore metadata store (room status, sizes, transfer counts, session history), with an
  in-memory fallback.
- Abuse controls: origin allow-list, per-IP connection cap, relay byte budget, per-socket rate
  limits, and dropping peers that can't prove they hold the key.
- Security headers (CSP, HSTS in production), a JSON health check, graceful shutdown, tests and CI.

[Unreleased]: https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/sharmaAshish-dev/peer-drop-p2p-file-share/releases/tag/v0.1.0
