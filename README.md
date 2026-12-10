# Velora Remote

A secure remote desktop application for Windows: view and control other computers, run several sessions at once in tabs or a live grid, transfer files, and sync the clipboard, with the computer owner always in control.

![logo](build/icon.png)

## Features

| Area | What you get |
| --- | --- |
| Identity | Every device gets a permanent 9-digit ID derived from its own Ed25519 key. The rendezvous server only binds an ID after a signed challenge, so IDs can't be hijacked. |
| Remote screen | Real-time WebRTC video (H.264 → VP8 fallback) at native resolution, with Speed / Balanced / Best quality presets. |
| Control | Native mouse (move, all 5 buttons, wheel) and keyboard injection through Win32 `SendInput`, plus a menu of special key combos (Win, Alt+Tab, Ctrl+Shift+Esc, …) and "type clipboard text". |
| Multi-monitor | The viewer sees every remote display and can switch between them live. |
| Multiple sessions | Any number of outgoing sessions shown as **tabs** or a live **grid**. Incoming sessions from several viewers at once. |
| File transfer | Browse the remote file system, upload (button or drag & drop), and download. Transfers are chunked with flow control, written atomically (`.part` then rename), and the protocol checks file sizes. |
| Clipboard | Two-way text and image sync. |
| Reconnection | Network drops reconnect automatically with exponential backoff. A host-issued resume token avoids asking the owner again. |
| Devices | Address book (aliases, favorites, online status, trusted devices) and full incoming/outgoing history with durations. |
| Desktop | Tray icon with live status and session controls, minimize/close to tray, launch at sign-in (optionally minimized), and per-category desktop notifications. |

## Security & consent model

- **Nothing is hidden from the owner.** While a session is active, the host shows an always-on-top indicator that cannot be closed (only *Disconnect* ends it), the tray icon turns red, its tooltip names the viewer, and a notification is sent.
- **Consent by default.** Each request opens an approval prompt listing the requester's name and ID. The owner chooses which permissions to grant: screen (always), keyboard & mouse, clipboard, files. Requests are declined automatically after a configurable timeout.
- **Unattended access** is opt-in and needs a password (minimum 6 characters). It can be restricted to *trusted devices only*. The host stores only `scrypt(password)`. The viewer proves knowledge with `HMAC(key, nonce|session|viewerId|hostId)`, so the password never crosses the network and a proof can't be replayed. Five failures lock a device out for 5 minutes.
- **Permissions are enforced on the host's main process** for every input, clipboard, and file request, and can be revoked live from the indicator, tray, or home screen.
- **Encryption.** Screen, input, clipboard, and files travel peer-to-peer over WebRTC (DTLS-SRTP / SCTP-over-DTLS). The rendezvous server only relays signaling.
- Renderers are sandboxed (`contextIsolation`, `sandbox`, strict CSP), and host-engine IPC channels are accepted only from the capture engine.

## Networking

- **Automatic (LAN) mode, the default.** Devices discover each other with UDP broadcast beacons (port 21119). The first device hosts an embedded rendezvous server (TCP 21118) and the others join it. If two devices start hosting at the same time, the younger one steps down so the network converges on one server. Nothing needs configuring.
- **Custom server mode** is for connecting over the internet. Run the standalone server on a reachable host and point every device at it (*Settings → Network*):

  ```bash
  node server/index.js --port 21118          # or: docker build -f server/Dockerfile -t velora-server .
  ```

  Put it behind a TLS reverse proxy to use `wss://`. Connections across different NATs may also need a TURN server. Add one under *Settings → Network → STUN / TURN* (`turn:user:pass@host:3478`).

## Project layout

```
src/
  main/                  Electron main process
    index.js             bootstrap, protocol, lifecycle
    host-manager.js      incoming sessions: consent, auth, permissions, enforcement
    ipc.js  windows.js  tray.js  notifier.js  preload.js
    input/               SendInput injector (koffi FFI) + DOM-code → VK keymap
    services/            settings, identity, auth, signaling client, network election,
                         device book/history, clipboard sync, file service
  renderer/
    app/                 main UI (views: home, sessions, devices, settings; lib: client session)
    host/                hidden capture engine (screen capture → WebRTC)
    consent/ indicator/  owner-facing approval prompt and session indicator
    shared/              icons, chunked messaging, file-transfer protocol
    styles/ assets/      design system, bundled fonts (Inter, Sora)
  shared/                ID derivation and protocol constants (app + server)
server/                  standalone rendezvous server (+ Dockerfile)
test/unit                node:test unit tests (crypto, server, protocols, file service)
test/e2e                 Playwright-driven tests of real app instances
build/                   icons and NSIS installer customizations
```

## Development

```bash
npm install
npm start                # run the app
npm test                 # unit tests
npm run test:e2e         # end-to-end: launches several real instances (moves your mouse briefly)
npm run dist             # build dist/Velora-Remote-Setup-<version>.exe
```

Set `VELORA_EXE="dist/win-unpacked/Velora Remote.exe"` to run the e2e suite against the packaged build. Separate profiles (`--profile=name` or `VELORA_USER_DATA`) let several independent devices run on one machine.

> If you launch from a VS Code terminal, unset `ELECTRON_RUN_AS_NODE` first; VS Code sets it, and it makes Electron behave like plain Node.

## Known limitations

- Windows only (input injection uses Win32 APIs).
- Like any non-service app, it can't capture or control the secure desktop (UAC prompts, lock screen), and Windows blocks input into elevated windows unless Velora itself runs as administrator.
- Ctrl+Alt+Del can't be injected (Windows reserves it).
- The installer is unsigned, so Windows SmartScreen will warn until it's code-signed.
