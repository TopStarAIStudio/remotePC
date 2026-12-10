'use strict';
/**
 * Velora Remote - main process entry point.
 */
const path = require('path');
const fs = require('fs');
const { app, protocol, net, nativeImage, screen } = require('electron');
const { pathToFileURL } = require('url');

// ------------------------------------------------------------------ profile
// Separate profiles allow several independent devices on one machine
// (used by the end-to-end tests): --profile=<name> or VELORA_USER_DATA.
const profileArg = process.argv.find((a) => a.startsWith('--profile='));
if (process.env.VELORA_USER_DATA) app.setPath('userData', process.env.VELORA_USER_DATA);
else if (profileArg) app.setPath('userData', path.join(app.getPath('appData'), `Velora Remote-${profileArg.split('=')[1]}`));
app.setAppUserModelId('com.velora.remote');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Screen capture must keep running while windows are hidden / occluded.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const { getSettings } = require('./services/settings');
const { loadIdentity } = require('./services/identity');
const { SignalingClient } = require('./services/signaling-client');
const { NetworkManager } = require('./services/network');
const { DeviceBook } = require('./services/devices');
const { ClipboardSync } = require('./services/clipboard-sync');
const { FileService } = require('./services/file-service');
const { InputInjector } = require('./input/injector');
const { HostManager } = require('./host-manager');
const { Windows } = require('./windows');
const { TrayController } = require('./tray');
const { Notifier } = require('./notifier');
const { registerIpc } = require('./ipc');

const RENDERER_ROOT = path.join(__dirname, '..', 'renderer');
const ASSETS = path.join(__dirname, '..', '..', 'build');
const logLines = [];
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  logLines.push(line);
  if (logLines.length > 400) logLines.shift();
  if (process.env.VELORA_DEBUG) console.log(line);
}

let quitting = false;
const ctx = { log, logLines };

// Never let an unexpected error take down (or block) the resident process.
process.on('uncaughtException', (e) => log(`uncaught: ${e && e.stack ? e.stack : e}`));
process.on('unhandledRejection', (e) => log(`unhandled rejection: ${e && e.stack ? e.stack : e}`));

function loadIcon(name) {
  const p = path.join(ASSETS, name);
  return fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
}

function startHidden() {
  return process.argv.includes('--hidden') || (app.getLoginItemSettings().wasOpenedAtLogin && ctx.settings.get('startup.startMinimized'));
}

function applyLoginSettings() {
  if (!app.isPackaged) return; // never register a dev build to run at login
  app.setLoginItemSettings({
    openAtLogin: !!ctx.settings.get('startup.launchAtLogin'),
    args: ctx.settings.get('startup.startMinimized') ? ['--hidden'] : [],
  });
}

app.whenReady().then(async () => {
  protocol.handle('app', (req) => {
    const { host, pathname } = new URL(req.url);
    if (host !== 'bundle') return new Response('Not found', { status: 404 });
    const file = path.normalize(path.join(RENDERER_ROOT, decodeURIComponent(pathname)));
    if (!file.startsWith(RENDERER_ROOT)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });

  const settings = getSettings();
  const identity = loadIdentity();
  const icons = {
    app: loadIcon('icon.png'),
    normal: loadIcon('tray.png'),
    active: loadIcon('tray-active.png'),
  };
  Object.assign(ctx, { settings, identity, icons });

  ctx.devices = new DeviceBook();
  ctx.files = new FileService();
  ctx.clipboard = new ClipboardSync();
  ctx.injector = new InputInjector();
  ctx.notifier = new Notifier({ settings, icon: icons.app, log });
  ctx.windows = new Windows({ settings, icon: icons.app, log, isQuitting: () => quitting });
  ctx.signaling = new SignalingClient(identity, { name: settings.get('deviceName') });
  ctx.network = new NetworkManager({ settings, signaling: ctx.signaling, identity, log });
  ctx.clientSessions = [];
  ctx.clientClipboardWanted = () => ctx.clientSessions.some((c) => c.state === 'connected' && c.clipboard);
  ctx.displayById = (id) => {
    const all = screen.getAllDisplays();
    return all.find((d) => String(d.id) === String(id)) || screen.getPrimaryDisplay();
  };
  ctx.host = new HostManager(ctx);
  ctx.quit = () => { quitting = true; app.quit(); };

  // ---- signaling routing: messages for the host role vs. the viewer role
  ctx.signaling.on('relay', (from, data, fromName) => {
    if (!data || typeof data !== 'object') return;
    if (data.dir === 'h') ctx.host.onRelay(from, data, fromName);
    else if (data.dir === 'c') ctx.windows.sendToMain('signal:relay', from, data, fromName);
  });
  ctx.signaling.on('relay-fail', (to, sid, reason) => ctx.windows.sendToMain('signal:relay-fail', to, sid, reason));
  ctx.network.on('status', (st) => {
    ctx.windows.sendToMain('net:status', st);
    if (ctx.tray) ctx.tray.refresh();
  });

  ctx.clipboard.on('change', (content) => {
    ctx.windows.sendToHost('host:clipboard-local', content);
    ctx.windows.sendToMain('clipboard:local', content);
  });

  ctx.host.on('changed', (list) => {
    ctx.windows.updateIndicator(list);
    ctx.windows.sendToMain('host:sessions', list);
    if (ctx.tray) ctx.tray.refresh();
  });

  ctx.windows.onConsentClosed = (sid) => ctx.host.decide(sid, false, null, 'rejected');
  ctx.windows.onHostCrash = () => ctx.host.endAll('host-error');
  ctx.windows.onHiddenToTray = () => {
    if (ctx.tray) ctx.tray.balloon('Velora Remote is still running', 'You can still receive connections. Use the tray icon to open or quit.');
  };

  registerIpc(ctx);

  ctx.windows.createHost();
  ctx.windows.createMain({ show: !startHidden() });

  ctx.tray = new TrayController({
    icons,
    identity,
    settings,
    host: ctx.host,
    windows: ctx.windows,
    getClientSessions: () => ctx.clientSessions,
    signalingState: () => ctx.signaling.state,
    actions: {
      setSetting: (k, v) => ctx.setSetting(k, v),
      closeClientSession: (key) => ctx.windows.sendToMain('client:close', key),
      quit: () => ctx.quit(),
    },
  });

  applyLoginSettings();
  ctx.applyLoginSettings = applyLoginSettings;
  screen.on('display-added', () => ctx.windows.sendToHost('host:displays-changed'));
  screen.on('display-removed', () => ctx.windows.sendToHost('host:displays-changed'));
  screen.on('display-metrics-changed', () => ctx.windows.sendToHost('host:displays-changed'));

  await ctx.network.start();
  log(`Velora started. ID ${identity.id}, userData ${app.getPath('userData')}`);
});

app.on('second-instance', () => {
  if (ctx.windows) ctx.windows.showMain();
});

app.on('window-all-closed', () => {
  // Stay resident in the tray; quitting is explicit.
  if (quitting) app.quit();
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', (e) => {
  if (ctx.cleanedUp || !ctx.host) return;
  e.preventDefault();
  ctx.cleanedUp = true;
  try { ctx.host.endAll('host-shutdown'); } catch { /* ignore */ }
  try { ctx.windows.sendToMain('client:close-all'); } catch { /* ignore */ }
  try { ctx.settings.flush(); ctx.devices.flush(); } catch { /* ignore */ }
  Promise.race([
    Promise.all([ctx.files.closeAll(), ctx.network.shutdown()]),
    new Promise((r) => setTimeout(r, 1500)),
  ]).finally(() => app.exit(0));
});
