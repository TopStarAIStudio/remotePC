'use strict';
/**
 * Host side of remote sessions (this computer being accessed).
 *
 * Owns the security decisions: who may connect (consent prompt, unattended
 * password, trusted devices, resume tokens), which permissions a session has,
 * and it enforces those permissions on every input / clipboard / file request
 * coming from the hidden capture engine. Active sessions are always surfaced
 * to the owner (indicator window, tray, notifications).
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { verifyProof, AttemptLimiter, ResumeTokens } = require('./services/auth');

const MAX_SESSIONS = 8;

class HostManager extends EventEmitter {
  constructor(ctx) {
    super();
    this.ctx = ctx; // { settings, identity, signaling, devices, injector, clipboard, files, notifier, windows, log }
    this.sessions = new Map();
    this.limiter = new AttemptLimiter();
    this.tokens = new ResumeTokens();
    this.stats = { inputEvents: 0, filesReceived: 0, bytesReceived: 0, clipboardApplied: 0 };
    // keep resume tokens of live sessions fresh
    this.tokenTimer = setInterval(() => { for (const s of this.active()) this.tokens.touch(s.token); }, 30000);
    this.tokenTimer.unref?.();
  }

  // ------------------------------------------------------------ helpers
  get settings() { return this.ctx.settings; }

  reply(peerId, data) { this.ctx.signaling.relay(peerId, { ...data, dir: 'c' }); }

  list() {
    return [...this.sessions.values()].filter((s) => s.state !== 'ended').map((s) => this.publicView(s));
  }

  active() { return [...this.sessions.values()].filter((s) => s.state === 'active'); }

  publicView(s) {
    return {
      sid: s.sid, peerId: s.peerId, peerName: s.peerName, state: s.state, method: s.method,
      permissions: { ...s.permissions }, startedAt: s.startedAt, connected: !!s.connected,
    };
  }

  changed() { this.emit('changed', this.list()); }

  unattendedAvailableFor(peerId) {
    const u = this.settings.get('security.unattended');
    if (!u || !u.enabled || !u.key) return false;
    if (u.trustedOnly) return (this.settings.get('security.trustedDevices') || []).includes(peerId);
    return true;
  }

  defaultPermissions() {
    const d = this.settings.get('security.defaultPermissions') || {};
    return { view: true, control: d.control !== false, clipboard: d.clipboard !== false, files: d.files !== false };
  }

  // ------------------------------------------------------------ signaling
  onRelay(from, data, fromName) {
    const sid = typeof data.sid === 'string' ? data.sid.slice(0, 64) : null;
    if (!sid) return;
    const s = this.sessions.get(sid);
    if (s && s.peerId !== from) return; // session IDs are bound to the requesting device

    switch (data.k) {
      case 'req': return this.onRequest(from, sid, data, fromName);
      case 'auth': return s && this.onAuth(s, data);
      case 'answer':
      case 'ice':
        if (s && s.state === 'active') this.ctx.windows.sendToHost('host:signal', sid, data);
        return undefined;
      case 'bye':
        if (s) this.end(sid, 'peer-closed', { notifyPeer: false, keepToken: !!data.reconnecting });
        return undefined;
      default:
        return undefined;
    }
  }

  onRequest(from, sid, data, fromName) {
    if (this.sessions.has(sid)) return;
    const peerName = String(data.name || fromName || 'Remote device').slice(0, 64);
    if (!this.settings.get('security.acceptIncoming')) {
      return this.reply(from, { k: 'denied', sid, reason: 'not-accepting' });
    }
    if (this.list().length >= MAX_SESSIONS) return this.reply(from, { k: 'denied', sid, reason: 'busy' });

    const s = {
      sid, peerId: from, peerName, state: 'auth', method: null, permissions: {},
      nonce: crypto.randomBytes(24).toString('hex'), createdAt: Date.now(),
      displayId: null, connected: false, consentWin: null, consentTimer: null,
    };
    this.sessions.set(sid, s);

    // Resume a dropped session without asking again.
    if (data.resume) {
      const prev = this.tokens.consume(String(data.resume), from);
      if (prev) {
        this.ctx.log(`session ${sid}: resumed for ${from}`);
        return this.authorize(s, prev.permissions, 'resume', String(data.resume));
      }
    }

    const unattended = this.unattendedAvailableFor(from);
    this.reply(from, {
      k: 'challenge', sid, nonce: s.nonce, hostName: this.settings.get('deviceName'),
      unattended, salt: unattended ? this.settings.get('security.unattended.salt') : null,
    });
    this.changed();
  }

  onAuth(s, data) {
    if (s.state !== 'auth' && s.state !== 'pending') return;
    if (data.method === 'password') {
      if (!this.unattendedAvailableFor(s.peerId)) {
        return this.reply(s.peerId, { k: 'auth-fail', sid: s.sid, reason: 'unattended-disabled' });
      }
      if (this.limiter.isLocked(s.peerId)) {
        return this.reply(s.peerId, { k: 'auth-fail', sid: s.sid, reason: 'locked' });
      }
      const ok = verifyProof(this.settings.get('security.unattended.key'), data.proof, {
        nonce: s.nonce, sid: s.sid, clientId: s.peerId, hostId: this.ctx.identity.id,
      });
      if (!ok) {
        const locked = this.limiter.fail(s.peerId);
        this.ctx.log(`session ${s.sid}: wrong password from ${s.peerId}`);
        this.ctx.notifier.notify('incomingRequest', 'Failed access attempt', `${s.peerName} (${s.peerId}) entered a wrong password.`);
        return this.reply(s.peerId, { k: 'auth-fail', sid: s.sid, reason: locked ? 'locked' : 'bad-password' });
      }
      this.limiter.success(s.peerId);
      this.closeConsent(s);
      return this.authorize(s, this.defaultPermissions(), 'password');
    }
    if (data.method === 'consent') {
      if (s.state === 'pending') return;
      s.state = 'pending';
      this.reply(s.peerId, { k: 'pending', sid: s.sid });
      this.openConsent(s);
      this.changed();
    }
  }

  // ------------------------------------------------------------ consent
  openConsent(s) {
    const timeout = (Number(this.settings.get('security.consentTimeoutSec')) || 45) * 1000;
    s.consentWin = this.ctx.windows.openConsent(s.sid);
    s.consentDeadline = Date.now() + timeout;
    s.consentTimer = setTimeout(() => this.decide(s.sid, false, null, 'timeout'), timeout);
    this.ctx.notifier.notify('incomingRequest', 'Incoming connection request', `${s.peerName} (${s.peerId}) wants to access this computer.`, () => this.ctx.windows.focusConsent(s.sid));
  }

  consentInfo(sid) {
    const s = this.sessions.get(sid);
    if (!s) return null;
    const known = this.ctx.devices.get(s.peerId);
    return {
      sid, peerId: s.peerId, peerName: s.peerName, deadline: s.consentDeadline,
      knownDevice: !!known, alias: known ? known.alias : '', defaults: this.defaultPermissions(),
    };
  }

  closeConsent(s) {
    clearTimeout(s.consentTimer);
    s.consentTimer = null;
    if (s.consentWin && !s.consentWin.isDestroyed()) s.consentWin.close();
    s.consentWin = null;
  }

  decide(sid, accept, perms, reason) {
    const s = this.sessions.get(sid);
    if (!s || s.state !== 'pending') return;
    this.closeConsent(s);
    if (!accept) {
      this.reply(s.peerId, { k: 'denied', sid, reason: reason || 'rejected' });
      this.ctx.devices.addHistory({ dir: 'in', peerId: s.peerId, peerName: s.peerName, start: Date.now(), end: Date.now(), result: reason || 'rejected' });
      this.sessions.delete(sid);
      this.changed();
      return;
    }
    const p = perms || this.defaultPermissions();
    this.authorize(s, { view: true, control: !!p.control, clipboard: !!p.clipboard, files: !!p.files }, 'consent');
  }

  // ------------------------------------------------------------ lifecycle
  authorize(s, permissions, method, existingToken) {
    s.state = 'active';
    s.method = method;
    s.permissions = { view: true, control: !!permissions.control, clipboard: !!permissions.clipboard, files: !!permissions.files };
    s.startedAt = Date.now();
    s.token = existingToken || this.tokens.issue(s.peerId, { permissions: s.permissions });
    s.historyId = this.ctx.devices.addHistory({ dir: 'in', peerId: s.peerId, peerName: s.peerName, start: s.startedAt, method, result: 'active' });
    this.reply(s.peerId, {
      k: 'accepted', sid: s.sid, permissions: s.permissions, resume: s.token,
      hostName: this.settings.get('deviceName'), method,
    });
    this.ctx.windows.sendToHost('host:start', {
      sid: s.sid, peerId: s.peerId, peerName: s.peerName, permissions: s.permissions,
      iceServers: this.settings.get('network.iceServers') || [],
    });
    if (method !== 'resume') {
      this.ctx.notifier.notify('sessionStarted', 'Remote session started', `${s.peerName} (${s.peerId}) is now connected to this computer.`);
    }
    this.ctx.log(`session ${s.sid}: active (${method}) for ${s.peerId}`);
    this.updateClipboardWatch();
    this.changed();
  }

  /** Called by the host engine when the peer connection state changes. */
  onEngineState(sid, state) {
    const s = this.sessions.get(sid);
    if (!s) return;
    if (state === 'connected') {
      s.connected = true;
      this.changed();
    } else if (state === 'failed' || state === 'closed') {
      // network failure: keep the resume token so the viewer can reconnect.
      this.end(sid, 'network', { notifyPeer: false, keepToken: true });
    }
  }

  setPermissions(sid, patch) {
    const s = this.sessions.get(sid);
    if (!s || s.state !== 'active') return null;
    for (const k of ['control', 'clipboard', 'files']) if (k in patch) s.permissions[k] = !!patch[k];
    if (!s.permissions.control) this.ctx.injector.releaseAll(sid);
    this.tokens.revoke(s.token);
    s.token = this.tokens.issue(s.peerId, { permissions: s.permissions });
    this.ctx.windows.sendToHost('host:perm', sid, s.permissions, s.token);
    this.updateClipboardWatch();
    this.changed();
    return s.permissions;
  }

  end(sid, reason = 'closed', { notifyPeer = true, keepToken = false } = {}) {
    const s = this.sessions.get(sid);
    if (!s || s.state === 'ended') return;
    const wasActive = s.state === 'active';
    this.closeConsent(s);
    s.state = 'ended';
    this.sessions.delete(sid);
    try { this.ctx.injector.releaseAll(sid); } catch { /* ignore */ }
    if (!keepToken && s.token) this.tokens.revoke(s.token);
    if (notifyPeer) this.reply(s.peerId, { k: 'bye', sid, reason });
    this.ctx.windows.sendToHost('host:stop', sid);
    if (wasActive) {
      this.ctx.devices.updateHistory(s.historyId, { end: Date.now(), result: reason });
      this.ctx.notifier.notify('sessionEnded', 'Remote session ended', `${s.peerName} (${s.peerId}) disconnected${reason === 'network' ? ' (connection lost)' : ''}.`);
    }
    this.ctx.log(`session ${sid}: ended (${reason})`);
    this.updateClipboardWatch();
    this.changed();
  }

  endAll(reason = 'closed-by-host') {
    for (const sid of [...this.sessions.keys()]) this.end(sid, reason);
  }

  // ------------------------------------------------------------ engine requests
  session(sid, perm) {
    const s = this.sessions.get(sid);
    if (!s || s.state !== 'active') return null;
    if (perm && !s.permissions[perm]) return null;
    return s;
  }

  onInput(sid, m) {
    const s = this.session(sid, 'control');
    if (!s || !m || typeof m.t !== 'string') return;
    const inj = this.ctx.injector;
    this.stats.inputEvents += 1;
    try {
      switch (m.t) {
        case 'mm': case 'md': case 'mu': {
          const display = this.ctx.displayById(s.displayId);
          if (!display) return;
          const p = inj.toPhysical(display, m.x, m.y);
          inj.moveTo(p.x, p.y);
          if (m.t !== 'mm') inj.button(sid, m.b | 0, m.t === 'md');
          break;
        }
        case 'mw': inj.wheel(Number(m.dx) || 0, Number(m.dy) || 0); break;
        case 'kd': inj.key(sid, String(m.code), true); break;
        case 'ku': inj.key(sid, String(m.code), false); break;
        case 'kr': inj.releaseAll(sid); break;
        case 'combo': if (Array.isArray(m.codes)) inj.combo(sid, m.codes.slice(0, 6).map(String)); break;
        case 'type': inj.typeText(String(m.text || '')); break;
        default:
      }
    } catch (e) {
      this.ctx.log(`input error: ${e.message}`);
    }
  }

  setDisplay(sid, displayId) {
    const s = this.sessions.get(sid);
    if (s) s.displayId = displayId;
  }

  onClipboard(sid, content) {
    if (!this.session(sid, 'clipboard')) return;
    this.ctx.clipboard.apply(content).then(() => { this.stats.clipboardApplied += 1; })
      .catch((e) => this.ctx.log(`clipboard apply failed: ${e.message}`));
  }

  updateClipboardWatch() {
    if (this.active().some((s) => s.permissions.clipboard) || this.ctx.clientClipboardWanted()) this.ctx.clipboard.start();
    else this.ctx.clipboard.stop();
  }
}

module.exports = { HostManager };
