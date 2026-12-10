/**
 * Owns every outgoing ClientSession, routes signaling replies to them and
 * keeps the main process (tray, clipboard watcher) informed.
 */
import { ClientSession } from './client-session.js';

const api = window.velora;

export class SessionManager extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.sessions = new Map(); // key -> ClientSession
    this.activeKey = null;

    api.on('signal:relay', (from, data) => {
      for (const s of this.sessions.values()) {
        if (s.peerId === from && s.sid === data.sid) { s.onRelay(data); return; }
      }
    });
    api.on('signal:relay-fail', (to, sid) => {
      for (const s of this.sessions.values()) if (s.peerId === to && s.sid === sid) s.onRelayFail();
    });
    api.on('clipboard:local', (content) => {
      for (const s of this.sessions.values()) s.pushClipboard(content);
    });
    api.on('client:close', (key) => this.close(key));
    api.on('client:close-all', () => { for (const k of [...this.sessions.keys()]) this.close(k); });
  }

  list() { return [...this.sessions.values()]; }

  get(key) { return this.sessions.get(key); }

  open(peerId, { password } = {}) {
    if (peerId === this.app.info.id) throw new Error('This is your own ID.');
    const existing = this.list().find((s) => s.peerId === peerId && !['ended', 'failed'].includes(s.state));
    if (existing) {
      this.activate(existing.key);
      return existing;
    }
    const st = this.app.settings;
    const s = new ClientSession({
      peerId,
      password,
      myName: st.deviceName,
      iceServers: st.network.iceServers,
      quality: st.session.quality,
      clipboard: st.session.clipboardSync,
    });
    this.sessions.set(s.key, s);
    s.addEventListener('state', () => { this.report(); this.emit('state', s); });
    s.addEventListener('info', () => { this.report(); this.emit('info', s); });
    this.activeKey = s.key;
    this.emit('added', s);
    s.connect();
    this.report();
    return s;
  }

  activate(key) {
    if (!this.sessions.has(key)) return;
    this.activeKey = key;
    this.emit('activate', this.sessions.get(key));
  }

  close(key) {
    const s = this.sessions.get(key);
    if (!s) return;
    s.close();
    this.sessions.delete(key);
    if (this.activeKey === key) this.activeKey = this.list().length ? this.list()[this.list().length - 1].key : null;
    this.emit('removed', s);
    this.report();
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  report() {
    api.send('client:sessions', this.list().map((s) => ({
      key: s.key, peerId: s.peerId, name: s.name, state: s.state,
      clipboard: s.clipboardEnabled && !!s.permissions.clipboard,
    })));
  }
}
