<div align="center">

<img src="build/icon.png" alt="Velora Remote" width="128" height="128">

# Velora Remote

**Your desk, anywhere. Beautifully, securely, in real time.**

A remote desktop app for Windows, built for people who care how their tools look *and* how safe they are.

![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-6d5dfc?style=for-the-badge)
![Electron](https://img.shields.io/badge/Electron-45-a855f7?style=for-the-badge&logo=electron&logoColor=white)
![WebRTC](https://img.shields.io/badge/WebRTC-DTLS--SRTP-2ea8ff?style=for-the-badge&logo=webrtc&logoColor=white)
![Tests](https://img.shields.io/badge/tests-25%20passing-34d399?style=for-the-badge)

<br><br>

<img src="docs/screenshots/home.png" alt="Velora Remote home screen" width="900">

</div>

---

## ✨ Why Velora?

Most remote desktop tools feel like they were designed in 2005. Velora brings a dark-charcoal, glassmorphism interface with purple and electric-blue gradients to something you use every day, without cutting corners on privacy.

- 🖥️ **See and control** another computer with crisp, low-latency video
- 🗂️ **Juggle many desks at once** in tabs, or watch them all side by side in a live grid
- 🛡️ **Stay in charge**: nobody gets in without your say-so, and you always know who's connected
- ⚡ **Zero setup on your local network**: install on two PCs and they find each other

---

## 📸 A look inside

<table>
<tr>
<td width="50%" align="center"><img src="docs/screenshots/host-incoming.png" alt="Incoming session on the host"><br><sub><b>You're always in control</b>: see who's connected and change permissions with one click</sub></td>
<td width="50%" align="center"><img src="docs/screenshots/waiting-for-approval.png" alt="Waiting for approval"><br><sub><b>Polite by default</b>: every connection waits for the owner's approval</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/screenshots/devices.png" alt="Address book"><br><sub><b>Address book</b>: favorites, online status, and trusted devices</sub></td>
<td align="center"><img src="docs/screenshots/history.png" alt="Connection history"><br><sub><b>History</b>: every incoming and outgoing session, with how long it lasted</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/screenshots/settings.png" alt="Settings"><br><sub><b>Settings</b>: startup, tray, notifications, security, and network</sub></td>
<td align="center"><img src="docs/screenshots/sessions-empty.png" alt="Sessions"><br><sub><b>Sessions</b>: open several desks and switch between tabs or a live grid</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/screenshots/approval-prompt.png" alt="Approval prompt" width="300"><br><sub><b>Approval prompt</b>: the owner chooses exactly what to allow</sub></td>
<td align="center" valign="middle"><img src="docs/screenshots/session-banner.png" alt="Session banner"><br><sub><b>Always-visible banner</b>: shown for as long as someone is connected; only <i>Disconnect</i> removes it</sub></td>
</tr>
</table>

---

## 🎨 Features

<table>
<tr>
<td width="50%" valign="top">

### 🔗 Connect
- A permanent **9-digit ID** for every computer, tied to its own cryptographic key
- **Live video** at native resolution: H.264 with VP8 fallback
- **Speed · Balanced · Best quality** presets
- **Multi-monitor**: switch between remote screens live

</td>
<td width="50%" valign="top">

### 🎮 Control
- Native **mouse and keyboard** through the Windows `SendInput` API
- All 5 mouse buttons, scrolling, and pixel-accurate positioning
- One-click combos: **Win, Alt+Tab, Ctrl+Shift+Esc, Win+D, Win+R…**
- **Type clipboard text** into fields that block pasting

</td>
</tr>
<tr>
<td valign="top">

### 📁 Share
- **Browse remote files**, then upload or download them
- **Drag & drop** files onto the remote screen to send them
- **Clipboard sync** for text *and* images, in both directions
- Transfers are verified and written safely (`.part` → rename)

</td>
<td valign="top">

### 🧭 Organize
- **Tabs or grid** for any number of sessions
- **Address book** with aliases, favorites, and online status
- **Full history** of incoming and outgoing sessions
- **Auto-reconnect** when the network hiccups, with no need to ask for approval again

</td>
</tr>
</table>

### 🪟 Feels at home on Windows
Minimize to the system tray · tray menu with live session controls · launch at sign-in (optionally hidden) · notifications you can tune by category · a proper installer with Start Menu and desktop shortcuts.

---

## 🛡️ Privacy, by design

> **Velora never hides active remote access from the owner of a computer. Ever.**

| | |
| --- | --- |
| 🙋 **Ask first** | Every request opens an approval prompt showing who is asking. You choose what they get: screen, keyboard & mouse, clipboard, files. |
| 👁️ **Always visible** | While someone is connected, an on-top banner stays on screen. It can't be hidden, only *Disconnect* ends it. The tray icon turns red, too. |
| ✋ **Change your mind** | Revoke control, clipboard, or file access mid-session from the banner, tray, or home screen. |
| 🔑 **Unattended access, done right** | Opt-in and password-protected. Can be limited to trusted devices. The password never travels over the network, and 5 wrong guesses lock that device out for 5 minutes. |
| 🔒 **Encrypted end to end** | Screen, input, clipboard, and files travel peer-to-peer over WebRTC (DTLS-SRTP). The server only helps the two computers find each other. |
| 🪪 **Unforgeable IDs** | Each ID comes from a device's own Ed25519 key, and the server checks a signed challenge before accepting it. |

---

## 🚀 Quick start

### Install
1. Download `Velora-Remote-Setup-<version>.exe` from **[Releases](../../releases)**, or build it yourself (see below).
2. Run it. Windows SmartScreen may warn you because the installer isn't code-signed yet: click **More info → Run anyway**.
3. If Windows Firewall asks, allow Velora on **Private networks**.

### Connect two computers on the same network
1. Open Velora on both PCs and wait for the green **Online** pill.
2. On the PC you want to control, note the **9-digit ID**.
3. On the other PC, type that ID and hit **Connect**.
4. Click **Accept** on the remote PC, and you're in. 🎉

> 💡 **Skip the approval step:** set an unattended access password under *Settings → Security*, then use the 🔑 button next to **Connect**.

---

## 🌍 Connecting across the internet

On a local network, Velora finds other devices on its own. To reach computers in **other homes, offices, or countries**, both PCs need a server they can reach. You have two options:

**Option A: Tailscale (free, about 5 minutes)**
Install [Tailscale](https://tailscale.com) on every PC and sign in with the same account. It makes them behave as if they were on one network. Then choose *Settings → Network → Custom server*:
- **Hosting PC:** turn on *Host a server on this computer*, address `ws://127.0.0.1:21118`
- **Every other PC:** address `ws://<hosting PC's Tailscale IP>:21118`

**Option B: your own public server (works anywhere, no extra software)**
Run the included rendezvous server on any cloud VM:

```bash
node server/index.js --port 21118
# or with Docker
docker build -f server/Dockerfile -t velora-server . && docker run -p 21118:21118 velora-server
```

Point every PC at `ws://<server-ip>:21118` (or `wss://` behind a TLS proxy). On strict networks, also add a TURN relay under *Settings → Network → STUN / TURN*, for example `turn:user:pass@host:3478`.

---

## 🧠 How it works

```mermaid
flowchart LR
    V["🖥️ Viewer<br/>Velora app"] -- "signed hello, ID lookup,<br/>offer / answer / ICE" --> S(("🛰️ Rendezvous<br/>server"))
    H["💻 Host<br/>Velora app"] -- "signed hello" --> S
    V <== "🔒 WebRTC (DTLS-SRTP)<br/>video · input · clipboard · files" ==> H
```

- **Main process** (Node.js): identity, security decisions, permission enforcement, native input injection, tray, notifications
- **Capture engine** (hidden window): captures the screen and streams it over WebRTC
- **UI** (sandboxed renderer): the interface you see, built with plain ES modules and a custom design system
- **Rendezvous server**: tiny, stateless, and can run inside the app or on its own

---

## 🛠️ For developers

```bash
npm install          # install dependencies
npm start            # run the app
npm test             # 10 unit tests: crypto, server, protocols, file safety
npm run test:e2e     # 15 end-to-end tests with real app instances (moves your mouse briefly)
npm run dist         # build dist/Velora-Remote-Setup-<version>.exe
```

> ⚠️ Launching from a VS Code terminal? Unset `ELECTRON_RUN_AS_NODE` first. VS Code sets it, and it stops Electron from starting properly.

The end-to-end suite starts several independent copies of the app (each with its own identity) and checks real connections between them: streaming, monitor switching, cursor accuracy, keyboard, hash-verified file transfer, clipboard, consent, permission changes, reconnection, tabs and grid, the session indicator, and history. Set `VELORA_EXE="dist/win-unpacked/Velora Remote.exe"` to run it against the packaged build.

<details>
<summary><b>📂 Project structure</b></summary>

```
src/
  main/                  Electron main process
    index.js             startup, app:// protocol, lifecycle
    host-manager.js      incoming sessions: consent, auth, permissions, enforcement
    ipc.js  windows.js  tray.js  notifier.js  preload.js
    input/               SendInput injector (koffi FFI) + keyboard map
    services/            settings, identity, auth, signaling, LAN election,
                         devices/history, clipboard, file service
  renderer/
    app/                 main UI: home, sessions, devices, settings
    host/                hidden capture engine
    consent/ indicator/  approval prompt and session banner
    shared/              icons, chunked messaging, file-transfer protocol
    styles/ assets/      design system and bundled fonts (Inter, Sora)
  shared/                ID derivation and protocol constants
server/                  standalone rendezvous server + Dockerfile
test/unit  test/e2e      node:test suites (e2e driven by Playwright)
build/                   icons and installer customizations
```

</details>

---

## 📌 Good to know

- **Windows only** for now: input control uses Windows APIs.
- Like other apps that don't run as a Windows service, Velora **can't show or control UAC prompts or the lock screen**. It also can't control apps running as administrator unless Velora itself runs as administrator.
- **Ctrl+Alt+Del** can't be sent remotely (Windows reserves it).
- Connecting across the internet needs Tailscale or your own server (see above).

---

<div align="center">

Made with 💜 by **[TopStarAIStudio](https://github.com/TopStarAIStudio)**

</div>
