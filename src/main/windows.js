'use strict';
/**
 * Window management: main UI, hidden capture engine, consent prompts and the
 * always-visible "remote session active" indicator.
 */
const path = require('path');
const { BrowserWindow, screen } = require('electron');

const PRELOAD = path.join(__dirname, 'preload.js');
const URL_BASE = 'app://bundle/';

function baseWebPreferences(extra = {}) {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    ...extra,
  };
}

class Windows {
  constructor({ settings, icon, log, isQuitting }) {
    this.settings = settings;
    this.icon = icon;
    this.log = log;
    this.isQuitting = isQuitting;
    this.main = null;
    this.host = null;
    this.indicator = null;
    this.consents = new Map();
    this.trayHintShown = false;
    this.onHiddenToTray = null;
  }

  // ---------------------------------------------------------------- main
  createMain({ show }) {
    const win = new BrowserWindow({
      width: 1320,
      height: 840,
      minWidth: 1040,
      minHeight: 680,
      show: false,
      title: 'Velora Remote',
      icon: this.icon,
      backgroundColor: '#0a0a0f',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#c9c6ff', height: 44 },
      webPreferences: baseWebPreferences({ backgroundThrottling: false }),
    });
    this.main = win;
    win.loadURL(`${URL_BASE}app/index.html`);
    win.once('ready-to-show', () => { if (show) win.show(); });
    win.on('minimize', () => {
      if (this.settings.get('window.minimizeToTray')) {
        win.hide();
        this.hintTray();
      }
    });
    win.on('close', (e) => {
      if (!this.isQuitting() && this.settings.get('window.closeToTray')) {
        e.preventDefault();
        win.hide();
        this.hintTray();
      }
    });
    win.on('closed', () => { this.main = null; });
    guardNavigation(win);
    return win;
  }

  hintTray() {
    if (this.trayHintShown) return;
    this.trayHintShown = true;
    if (this.onHiddenToTray) this.onHiddenToTray();
  }

  showMain(route) {
    if (!this.main) this.createMain({ show: true });
    const win = this.main;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (route) this.sendToMain('app:navigate', route);
  }

  sendToMain(channel, ...args) {
    if (this.main && !this.main.isDestroyed()) this.main.webContents.send(channel, ...args);
  }

  // ---------------------------------------------------------------- capture engine
  createHost() {
    const win = new BrowserWindow({
      show: false,
      width: 400,
      height: 300,
      skipTaskbar: true,
      webPreferences: baseWebPreferences({ backgroundThrottling: false }),
    });
    this.host = win;
    win.loadURL(`${URL_BASE}host/host.html`);
    win.webContents.on('render-process-gone', (_e, d) => {
      this.log(`host engine crashed: ${d.reason}; restarting`);
      this.host = null;
      if (this.onHostCrash) this.onHostCrash();
      setTimeout(() => this.createHost(), 500);
    });
    guardNavigation(win);
    return win;
  }

  sendToHost(channel, ...args) {
    if (this.host && !this.host.isDestroyed()) this.host.webContents.send(channel, ...args);
  }

  // ---------------------------------------------------------------- consent
  openConsent(sid) {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const w = 460; const h = 600;
    const win = new BrowserWindow({
      width: w,
      height: h,
      x: Math.round(display.workArea.x + (display.workArea.width - w) / 2),
      y: Math.round(display.workArea.y + (display.workArea.height - h) / 2),
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      title: 'Velora Remote - Incoming connection',
      icon: this.icon,
      show: false,
      webPreferences: baseWebPreferences(),
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadURL(`${URL_BASE}consent/consent.html?sid=${encodeURIComponent(sid)}`);
    win.once('ready-to-show', () => { win.show(); win.focus(); win.flashFrame(true); });
    win.on('closed', () => {
      this.consents.delete(sid);
      if (this.onConsentClosed) this.onConsentClosed(sid);
    });
    guardNavigation(win);
    this.consents.set(sid, win);
    return win;
  }

  focusConsent(sid) {
    const w = this.consents.get(sid);
    if (w && !w.isDestroyed()) { w.show(); w.focus(); }
  }

  // ---------------------------------------------------------------- indicator
  /** Shows the session indicator whenever this computer is being accessed. */
  updateIndicator(sessions) {
    const active = sessions.filter((s) => s.state === 'active');
    if (!active.length) {
      if (this.indicator && !this.indicator.isDestroyed()) this.indicator.destroy();
      this.indicator = null;
      return;
    }
    const height = 64 + (active.length - 1) * 52;
    if (!this.indicator || this.indicator.isDestroyed()) {
      const area = screen.getPrimaryDisplay().workArea;
      const width = 560;
      const win = new BrowserWindow({
        width,
        height,
        x: Math.round(area.x + (area.width - width) / 2),
        y: area.y + 10,
        frame: false,
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        closable: false, // the owner ends sessions with the Disconnect buttons, never by hiding this
        transparent: true,
        backgroundColor: '#00000000',
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: true,
        show: false,
        title: 'Velora Remote - Session active',
        webPreferences: baseWebPreferences(),
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true);
      win.loadURL(`${URL_BASE}indicator/indicator.html`);
      win.once('ready-to-show', () => win.showInactive());
      guardNavigation(win);
      this.indicator = win;
    } else {
      const b = this.indicator.getBounds();
      this.indicator.setBounds({ ...b, height });
      if (!this.indicator.isVisible()) this.indicator.showInactive();
    }
    this.indicator.webContents.send('indicator:sessions', active);
  }
}

/** Renderers only ever load bundled pages; external links open nowhere. */
function guardNavigation(win) {
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(URL_BASE)) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

module.exports = { Windows };
