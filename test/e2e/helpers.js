'use strict';
/** Shared helpers for end-to-end tests that drive real Velora instances. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright');
const { createRendezvousServer } = require('../../server/lib/rendezvous-server');

const ROOT = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const server = createRendezvousServer({ port: 0, host: '127.0.0.1' });
  const port = await server.ready;
  return { server, url: `ws://127.0.0.1:${port}` };
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `velora-${prefix}-`));
}

/** Launches an isolated Velora instance (own profile = own device identity). */
async function launch(name, serverUrl, extraEnv = {}) {
  const userData = tmpDir(name);
  // pre-seed settings so tests never pop real notifications or touch real folders
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    deviceName: `Test-${name}`,
    notifications: { enabled: false },
    transfers: { receiveDir: path.join(userData, 'received') },
    window: { closeToTray: false, minimizeToTray: false },
  }));
  const env = { ...process.env, VELORA_USER_DATA: userData, VELORA_TEST: '1', ...extraEnv };
  if (serverUrl) env.VELORA_SERVER_URL = serverUrl; else delete env.VELORA_SERVER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  // VELORA_EXE=<path to packaged "Velora Remote.exe"> runs the suite against a build.
  const launchOpts = process.env.VELORA_EXE
    ? { executablePath: process.env.VELORA_EXE, args: [], env, timeout: 60000 }
    : { args: [ROOT], env, cwd: ROOT, timeout: 60000 };
  const app = await electron.launch(launchOpts);
  const win = await mainWindow(app);
  await win.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  await win.waitForFunction(() => window.__velora.net && window.__velora.net.signaling === 'online', null, { timeout: 30000 })
    .catch(async () => {
      // net status arrives via events; poll explicitly as a fallback
      await win.waitForFunction(async () => (await window.velora.invoke('net:status')).signaling === 'online', null, { timeout: 20000 });
    });
  const info = await win.evaluate(() => window.velora.invoke('app:info'));
  return { app, win, info, userData, name };
}

async function mainWindow(app) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    for (const w of app.windows()) {
      if (w.url().includes('/app/index.html')) return w;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('main window not found');
}

async function findWindow(app, fragment, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const w of app.windows()) if (w.url().includes(fragment)) return w;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`window ${fragment} not found`);
}

async function close(inst) {
  if (!inst) return;
  try {
    await Promise.race([inst.app.evaluate(({ app }) => app.exit(0)), new Promise((r) => setTimeout(r, 3000))]);
  } catch { /* ignore */ }
  try { await inst.app.close(); } catch { /* ignore */ }
  // remove the throwaway profile (identity, settings, received files)
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(inst.userData, { recursive: true, force: true }); break; } catch { await sleep(300); }
  }
}

module.exports = { startServer, launch, close, findWindow, sleep, tmpDir, ROOT };
