'use strict';
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { JsonStore } = require('./json-store');
const P = require('../../shared/protocol');

function defaults() {
  return {
    deviceName: os.hostname(),
    network: {
      mode: 'auto', // auto (LAN discovery + embedded server) or custom
      serverUrl: `ws://127.0.0.1:${P.DEFAULT_PORT}`,
      embeddedServer: false, // custom mode: also host a server for other devices
      embeddedPort: P.DEFAULT_PORT,
      lanDiscovery: true,
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    },
    startup: { launchAtLogin: false, startMinimized: true },
    window: { minimizeToTray: true, closeToTray: true },
    notifications: {
      enabled: true,
      incomingRequest: true,
      sessionStarted: true,
      sessionEnded: true,
      fileReceived: true,
      reconnecting: true,
    },
    security: {
      acceptIncoming: true,
      unattended: { enabled: false, salt: null, key: null, trustedOnly: false },
      trustedDevices: [], // device IDs allowed to use unattended access when trustedOnly
      defaultPermissions: { control: true, clipboard: true, files: true },
      consentTimeoutSec: 45,
    },
    session: { quality: 'balanced', clipboardSync: true, viewMode: 'tabs' },
    transfers: { receiveDir: path.join(app.getPath('downloads'), 'Velora') },
  };
}

let store;
function getSettings() {
  if (!store) store = new JsonStore(path.join(app.getPath('userData'), 'settings.json'), defaults());
  return store;
}

module.exports = { getSettings };
