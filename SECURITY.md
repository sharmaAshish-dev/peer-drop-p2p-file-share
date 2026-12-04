# Security Policy

PeerDrop moves people's files, so security reports are welcome and taken seriously.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report privately through GitHub: go to the repository's **Security** tab and choose
**Report a vulnerability**. Include:

- what an attacker can do, and what they need first (a share link, only a room code, nothing)
- steps to reproduce, or a proof of concept
- the version or commit you tested

You can expect an acknowledgement within 7 days. Once a fix is ready we coordinate disclosure with
you, and credit you in the release notes unless you prefer otherwise.

## Supported versions

Only the latest release on `main` receives security fixes.

## Security model

What PeerDrop is designed to guarantee:

- **The server never sees file contents or names.** Every frame between peers is sealed with
  AES-256-GCM. The key is generated in the sender's browser and travels only in the share link's
  `#fragment`, which browsers do not send to servers. The relay and the metadata store handle
  ciphertext only.
- **A password, if set, is required as well as the link.** The key is derived as
  `HKDF(secret ‖ PBKDF2(password, 310k iterations))`.
- **Integrity.** Frames are authenticated (GCM) and ordered by file and chunk index, and each file
  is checked against a SHA-256 chunk-tree hash before it is marked verified.
- **Knowing a room code is not enough** to take part: peers that cannot prove they hold the key are
  dropped.

Known limitations (by design, not vulnerabilities):

- Anyone who has the full link (and the password, if set) can download the files. Share links
  only over channels you trust.
- With a link but not the password, an attacker can try passwords offline. PBKDF2 slows this
  down; use a long password.
- The sender's and receivers' IP addresses are visible to each other on a direct WebRTC link, as
  with any peer-to-peer connection.
- A malicious *sender* can send harmful files. Treat received files like any download.
- The signaling server learns room codes, timing, file counts and total sizes.

In scope: the web app, the Node signaling and relay server, the wire protocol and crypto, and the
Firestore rules shipped here. Out of scope: your own deployment's infrastructure, social
engineering, and denial of service that needs traffic volumes beyond the documented rate limits.
