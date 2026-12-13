'use strict';
/** IPC handlers between renderers and the main process. */
const os = require('os');
const { app, ipcMain, desktopCapturer, dialog, shell, screen } = require('electron');
const { createPasswordRecord, computeProof } = require('./services/auth');
const { normalizeId } = require('../shared/id');

const SETTABLE = new Set([
  'deviceName',
  'network.mode', 'network.serverUrl', 'network.embeddedServer', 'network.embeddedPort', 'network.lanDiscovery', 'network.iceServers',
  'startup.launchAtLogin', 'startup.startMinimized',
  'window.minimizeToTray', 'window.closeToTray',
  'notifications.enabled', 'notifications.incomingRequest', 'notifications.sessionStarted', 'notifications.sessionEnded',
  'notifications.fileReceived', 'notifications.reconnecting',
  'security.acceptIncoming', 'security.unattended.enabled', 'security.unattended.trustedOnly',
  'security.defaultPermissions', 'security.consentTimeoutSec',
  'session.quality', 'session.clipboardSync', 'session.viewMode',
  'transfers.receiveDir',
]);

function registerIpc(ctx) {
  const { settings, identity, signaling, devices, files, host, windows, clipboard, notifier } = ctx;
  const handleOwner = new Map(); // file handle -> owner ("local" or a host session id)

  const fromHost = (e) => windows.host && !windows.host.isDestroyed() && e.sender === windows.host.webContents;
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => fn(e, ...a));
  const hostHandle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => {
    if (!fromHost(e)) throw new Error('Forbidden');
    return fn(e, ...a);
  });
  const hostOn = (ch, fn) => ipcMain.on(ch, (e, ...a) => { if (fromHost(e)) fn(...a); });

  function publicSettings() {
    const s = structuredClone(settings.get());
    const u = s.security.unattended;
    s.security.unattended = { enabled: !!u.enabled, trustedOnly: !!u.trustedOnly, hasPassword: !!u.key };
    return s;
  }

  ctx.setSetting = (key, value) => {
    if (!SETTABLE.has(key)) throw new Error(`Setting ${key} is not writable`);
    if (key === 'security.unattended.enabled' && value && !settings.get('security.unattended.key')) {
      throw new Error('Set an unattended access password first');
    }
    settings.set(key, value);
    if (key === 'deviceName') signaling.rename(String(value));
    if (key.startsWith('startup.')) ctx.applyLoginSettings();
    if (key === 'security.acceptIncoming' && !value) {
      // Pending (not yet accepted) requests are rejected; active sessions stay until ended explicitly.
      for (const s of host.list()) if (s.state !== 'active') host.decide(s.sid, false, null, 'not-accepting');
    }
    windows.sendToMain('settings:changed', publicSettings());
    if (ctx.tray) ctx.tray.refresh();
    return publicSettings();
  };

  // ---------------------------------------------------------------- app
  handle('app:info', () => ({
    id: identity.id,
    name: settings.get('deviceName'),
    version: app.getVersion(),
    platform: `${os.type()} ${os.release()}`,
    hostname: os.hostname(),
    isPackaged: app.isPackaged,
    userData: app.getPath('userData'),
  }));
  handle('app:quit', () => ctx.quit());
  handle('app:open-path', (_e, p) => shell.openPath(String(p)));
  handle('app:show-in-folder', (_e, p) => shell.showItemInFolder(String(p)));
  handle('win:hide-to-tray', () => { if (windows.main) windows.main.hide(); });

  // ---------------------------------------------------------------- settings
  handle('settings:get', () => publicSettings());
  handle('settings:set', (_e, key, value) => ctx.setSetting(key, value));
  handle('settings:set-password', (_e, pw) => {
    const rec = createPasswordRecord(pw);
    settings.set('security.unattended.salt', rec.salt);
    settings.set('security.unattended.key', rec.key);
    settings.set('security.unattended.enabled', true);
    host.tokens.map.clear();
    if (ctx.tray) ctx.tray.refresh();
    windows.sendToMain('settings:changed', publicSettings());
    return publicSettings();
  });
  handle('settings:clear-password', () => {
    settings.set('security.unattended', { enabled: false, salt: null, key: null, trustedOnly: settings.get('security.unattended.trustedOnly') });
    if (ctx.tray) ctx.tray.refresh();
    windows.sendToMain('settings:changed', publicSettings());
    return publicSettings();
  });

  // ---------------------------------------------------------------- signaling (viewer role)
  handle('signal:send', (_e, to, data) => {
    const id = normalizeId(to);
    if (!id || !data || typeof data !== 'object') return false;
    return signaling.relay(id, { ...data, dir: 'h' });
  });
  handle('signal:presence', (_e, ids) => signaling.presence((ids || []).map(String)));
  handle('net:status', () => ctx.network.status());
  handle('net:apply', () => ctx.network.apply().then(() => ctx.network.status()));
  handle('auth:proof', (_e, a) => computeProof(String(a.password), String(a.salt), {
    nonce: String(a.nonce), sid: String(a.sid), clientId: identity.id, hostId: String(a.hostId),
  }));

  // ---------------------------------------------------------------- devices & history
  handle('devices:list', () => ({
    devices: devices.list(),
    history: devices.history(),
    trusted: settings.get('security.trustedDevices') || [],
  }));
  handle('devices:upsert', (_e, id, patch) => {
    const nid = normalizeId(id);
    if (!nid) throw new Error('Invalid ID');
    const clean = {};
    for (const k of ['alias', 'favorite', 'name', 'note']) if (patch && k in patch) clean[k] = typeof patch[k] === 'string' ? patch[k].slice(0, 80) : !!patch[k];
    return devices.upsert(nid, clean);
  });
  handle('devices:remove', (_e, id) => devices.remove(String(id)));
  handle('devices:record-outgoing', (_e, id, name) => devices.recordOutgoing(String(id), String(name || '')));
  handle('devices:history-add', (_e, entry) => devices.addHistory({ ...entry, dir: 'out' }));
  handle('devices:history-update', (_e, id, patch) => devices.updateHistory(String(id), patch));
  handle('devices:clear-history', () => devices.clearHistory());
  handle('devices:trust', (_e, id, trusted) => {
    const nid = normalizeId(id);
    if (!nid) throw new Error('Invalid ID');
    const list = new Set(settings.get('security.trustedDevices') || []);
    if (trusted) list.add(nid); else list.delete(nid);
    settings.set('security.trustedDevices', [...list]);
    return [...list];
  });

  // ---------------------------------------------------------------- host engine
  hostHandle('host:sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    return sources.map((src, i) => {
      const d = displays.find((x) => String(x.id) === String(src.display_id)) || displays[i] || primary;
      return {
        sourceId: src.id,
        displayId: String(d.id),
        name: src.name,
        primary: d.id === primary.id,
        width: Math.round(d.size.width * d.scaleFactor),
        height: Math.round(d.size.height * d.scaleFactor),
        scaleFactor: d.scaleFactor,
        bounds: d.bounds,
      };
    });
  });
  hostHandle('host:info', () => ({ hostName: settings.get('deviceName'), os: `${os.type()} ${os.release()}` }));
  hostOn('host:signal-out', (sid, data) => {
    const s = host.session(sid);
    if (s) signaling.relay(s.peerId, { ...data, sid, dir: 'c' });
  });
  hostOn('host:state', (sid, state) => host.onEngineState(sid, state));
  hostOn('host:input', (sid, m) => host.onInput(sid, m));
  hostOn('host:display', (sid, displayId) => host.setDisplay(sid, String(displayId)));
  hostOn('host:clipboard', (sid, content) => host.onClipboard(sid, content));
  hostOn('host:end', (sid, reason) => host.end(sid, reason || 'closed'));

  const own = (h, owner) => { if (handleOwner.get(h) !== owner) throw new Error('Bad handle'); };
  const hostFiles = (sid) => { if (!host.session(sid, 'files')) throw new Error('File transfer is not permitted'); };
  hostHandle('host:fs-list', (_e, sid, dir) => { hostFiles(sid); return files.list(dir); });
  hostHandle('host:fs-open-read', async (_e, sid, p) => {
    hostFiles(sid);
    const r = await files.openRead(p);
    handleOwner.set(r.handle, sid);
    return r;
  });
  hostHandle('host:fs-read', (_e, sid, h, len) => { hostFiles(sid); own(h, sid); return files.read(h, len); });
  hostHandle('host:fs-open-write', async (_e, sid, dir, name) => {
    hostFiles(sid);
    const r = await files.openWrite(dir || settings.get('transfers.receiveDir'), name);
    handleOwner.set(r.handle, sid);
    return r;
  });
  hostHandle('host:fs-write', (_e, sid, h, data) => { hostFiles(sid); own(h, sid); return files.write(h, data); });
  hostHandle('host:fs-close', async (_e, sid, h, commit) => {
    own(h, sid);
    handleOwner.delete(h);
    const res = await files.close(h, { commit: !!commit && !!host.session(sid, 'files') });
    if (res) {
      host.stats.filesReceived += 1;
      host.stats.bytesReceived += res.size;
      const s = host.session(sid);
      notifier.notify('fileReceived', 'File received', `${require('path').basename(res.path)} from ${s ? s.peerName : 'remote device'}`, () => shell.showItemInFolder(res.path));
    }
    return res;
  });

  // ---------------------------------------------------------------- host controls (owner UI)
  handle('host:list', () => host.list());
  handle('host:end', (_e, sid) => host.end(String(sid), 'closed-by-host'));
  handle('host:end-all', () => host.endAll('closed-by-host'));
  handle('host:set-permissions', (_e, sid, patch) => host.setPermissions(String(sid), patch || {}));
  handle('consent:get', (_e, sid) => host.consentInfo(String(sid)));
  handle('consent:decide', (_e, sid, accept, perms, opts) => {
    const info = host.consentInfo(String(sid));
    if (info && accept && opts && opts.remember) devices.upsert(info.peerId, { name: info.peerName, lastSeen: Date.now() });
    host.decide(String(sid), !!accept, perms, accept ? null : 'rejected');
  });
  handle('indicator:get', () => host.list().filter((s) => s.state === 'active'));
  handle('indicator:open-main', () => windows.showMain('home'));

  // ---------------------------------------------------------------- viewer role helpers
  ipcMain.on('client:sessions', (_e, list) => {
    ctx.clientSessions = Array.isArray(list) ? list : [];
    host.updateClipboardWatch();
    if (ctx.tray) ctx.tray.refresh();
  });
  handle('client:clipboard-apply', async (_e, content) => {
    if (!ctx.clientClipboardWanted()) return false;
    await clipboard.apply(content);
    return true;
  });

  handle('local-fs:list', (_e, dir) => files.list(dir));
  handle('local-fs:open-read', async (_e, p) => {
    const r = await files.openRead(p);
    handleOwner.set(r.handle, 'local');
    return r;
  });
  handle('local-fs:read', (_e, h, len) => { own(h, 'local'); return files.read(h, len); });
  handle('local-fs:open-write', async (_e, name, dir) => {
    const r = await files.openWrite(dir || settings.get('transfers.receiveDir'), name);
    handleOwner.set(r.handle, 'local');
    return r;
  });
  handle('local-fs:write', (_e, h, data) => { own(h, 'local'); return files.write(h, data); });
  handle('local-fs:close', (_e, h, commit) => { own(h, 'local'); handleOwner.delete(h); return files.close(h, { commit: !!commit }); });

  handle('dialog:open-files', async () => {
    const r = await dialog.showOpenDialog(windows.main, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  handle('dialog:choose-dir', async () => {
    const r = await dialog.showOpenDialog(windows.main, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  // ---------------------------------------------------------------- diagnostics
  handle('diag:info', () => ({
    host: host.stats,
    clipboard: clipboard.stats,
    notifications: notifier.sent.slice(-20),
    logs: ctx.logLines.slice(-150),
    net: ctx.network.status(),
    tray: ctx.tray ? { tooltip: ctx.tray.tooltip, active: ctx.tray.busy } : null,
    displays: screen.getAllDisplays().map((d) => ({ id: String(d.id), bounds: d.bounds, scaleFactor: d.scaleFactor })),
  }));
  handle('diag:cursor', () => ctx.injector.cursorPos());
  handle('diag:simulate-drop', (_e, sid) => {
    if (!process.env.VELORA_TEST) throw new Error('Only available in test mode');
    windows.sendToHost('host:debug-drop', sid);
    return true;
  });
}

module.exports = { registerIpc };
