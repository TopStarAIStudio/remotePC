'use strict';
/**
 * Preload bridge. Renderers are sandboxed with context isolation; they get a
 * narrow, channel-whitelisted IPC surface and nothing else.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const ALLOWED_PREFIXES = [
  'app:', 'settings:', 'signal:', 'auth:', 'devices:', 'host:', 'client:', 'consent:',
  'indicator:', 'local-fs:', 'clipboard:', 'net:', 'diag:', 'win:', 'dialog:',
];
const allowed = (ch) => typeof ch === 'string' && ALLOWED_PREFIXES.some((p) => ch.startsWith(p));

contextBridge.exposeInMainWorld('velora', {
  platform: process.platform,
  invoke(channel, ...args) {
    if (!allowed(channel)) return Promise.reject(new Error(`Blocked channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  send(channel, ...args) {
    if (allowed(channel)) ipcRenderer.send(channel, ...args);
  },
  on(channel, cb) {
    if (!allowed(channel)) throw new Error(`Blocked channel ${channel}`);
    const fn = (_e, ...args) => cb(...args);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  pathForFile(file) {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
});
