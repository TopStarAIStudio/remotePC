/**
 * Outgoing remote session (this computer viewing/controlling another).
 *
 * Lifecycle: request -> challenge -> (password proof | owner consent | resume)
 * -> accepted -> WebRTC offer/answer -> connected. Network interruptions
 * trigger automatic reconnection with exponential backoff, resuming with a
 * host-issued token so the owner is not asked to approve again.
 */
import { sendJson, Reassembler } from '../../shared/messaging.js';
import { FileTransferPeer } from '../../shared/file-transfer.js';

const api = window.velora;
const MAX_RECONNECT_ATTEMPTS = 25;
const ATTEMPT_TIMEOUT_MS = 25000;

export const localFs = {
  list: (dir) => api.invoke('local-fs:list', dir),
  openRead: (p) => api.invoke('local-fs:open-read', p),
  read: (h, len) => api.invoke('local-fs:read', h, len),
  openWrite: (dir, name) => api.invoke('local-fs:open-write', name, dir),
  write: (h, data) => api.invoke('local-fs:write', h, data),
  close: (h, commit) => api.invoke('local-fs:close', h, commit),
};

let keySeq = 0;

export class ClientSession extends EventTarget {
  constructor({ peerId, password, myName, iceServers, quality, clipboard }) {
    super();
    this.key = `s${++keySeq}-${Date.now().toString(36)}`;
    this.peerId = peerId;
    this.password = password || '';
    this.myName = myName;
    this.iceServers = iceServers || [];
    this.quality = quality || 'balanced';
    this.clipboardEnabled = clipboard !== false;
    this.state = 'idle';
    this.detail = '';
    this.hostName = '';
    this.permissions = {};
    this.displays = [];
    this.activeDisplay = null;
    this.resume = null;
    this.attempt = 0;
    this.closedByUser = false;
    this.stream = null;
    this.stats = { fps: 0, kbps: 0, rtt: null, width: 0, height: 0, codec: '' };
    this.transfers = new Map();
    this.historyId = null;
    this.everConnected = false;
    this.reasm = new Reassembler();
  }

  get name() { return this.hostName || this.peerId; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  setState(state, detail = '') {
    this.state = state;
    this.detail = detail;
    this.emit('state', { state, detail });
  }

  // ------------------------------------------------------------ connect
  connect() {
    this.closedByUser = false;
    this._teardownPeer();
    this.sid = crypto.randomUUID();
    this.remoteSet = false;
    this.pendingIce = [];
    this.setState(this.attempt > 0 ? 'reconnecting' : 'connecting', this.attempt > 0 ? `Attempt ${this.attempt}` : 'Contacting device…');
    api.invoke('signal:send', this.peerId, { k: 'req', sid: this.sid, name: this.myName, resume: this.resume || undefined })
      .then((ok) => {
        if (!ok) this._onAttemptError('Not connected to the rendezvous server');
      });
    clearTimeout(this.attemptTimer);
    this.attemptTimer = setTimeout(() => {
      if (this.state === 'connecting' || this.state === 'negotiating' || this.state === 'reconnecting') {
        this._onAttemptError('Timed out');
      }
    }, ATTEMPT_TIMEOUT_MS);
  }

  _onAttemptError(msg) {
    if (this.closedByUser || this.state === 'ended') return;
    if (this.everConnected) this._scheduleReconnect(msg);
    else this._fail(msg);
  }

  _fail(msg) {
    clearTimeout(this.attemptTimer);
    clearTimeout(this.reconnectTimer);
    this._teardownPeer();
    this.setState('failed', msg);
    this._closeHistory(msg);
  }

  /** Called when the user types a password on the overlay. */
  async submitPassword(password) {
    this.password = password;
    if (!this.challenge) return;
    if (!this.challenge.unattended) {
      this.emit('notice', { level: 'warn', text: 'Unattended access is not enabled on this device. Waiting for approval.' });
      return;
    }
    await this._sendPasswordProof();
  }

  async _sendPasswordProof() {
    const c = this.challenge;
    const proof = await api.invoke('auth:proof', { password: this.password, salt: c.salt, nonce: c.nonce, sid: this.sid, hostId: this.peerId });
    api.invoke('signal:send', this.peerId, { k: 'auth', sid: this.sid, method: 'password', proof });
    this.setState('authenticating', 'Verifying password…');
  }

  requestApproval() {
    if (!this.challenge) return;
    api.invoke('signal:send', this.peerId, { k: 'auth', sid: this.sid, method: 'consent' });
    this.setState('waiting', 'Waiting for the remote user to accept…');
  }

  // ------------------------------------------------------------ signaling
  async onRelay(data) {
    if (data.sid !== this.sid) return;
    switch (data.k) {
      case 'challenge':
        this.challenge = data;
        this.hostName = data.hostName || this.hostName;
        this.emit('info');
        if (this.password && data.unattended) await this._sendPasswordProof();
        else {
          this.requestApproval();
          if (this.password && !data.unattended) this.emit('notice', { level: 'warn', text: 'Unattended access is off on that device; asking the owner instead.' });
        }
        break;
      case 'pending':
        this.setState('waiting', 'Waiting for the remote user to accept…');
        break;
      case 'auth-fail': {
        const text = data.reason === 'locked' ? 'Too many wrong passwords. Try again in a few minutes.'
          : data.reason === 'unattended-disabled' ? 'Unattended access is disabled on that device.'
            : 'Wrong password.';
        this.password = '';
        this.emit('notice', { level: 'error', text });
        this.setState('waiting', 'Waiting for approval - or enter the unattended access password.');
        // ensure the owner is asked as a fallback
        api.invoke('signal:send', this.peerId, { k: 'auth', sid: this.sid, method: 'consent' });
        break;
      }
      case 'accepted':
        this.permissions = data.permissions || {};
        this.resume = data.resume || null;
        this.hostName = data.hostName || this.hostName;
        this.method = data.method;
        this.setState('negotiating', 'Establishing secure connection…');
        this._createPeer();
        this.emit('info');
        break;
      case 'offer':
        await this._onOffer(data.sdp);
        break;
      case 'ice':
        if (!this.pc || !data.candidate) return;
        if (this.remoteSet) await this.pc.addIceCandidate(data.candidate).catch(() => {});
        else this.pendingIce.push(data.candidate);
        break;
      case 'denied': {
        const reasons = {
          rejected: 'The remote user declined the connection.',
          'not-accepting': 'That device is not accepting connections.',
          busy: 'That device has too many active sessions.',
          timeout: 'The remote user did not respond.',
        };
        this.resume = null;
        this._fail(reasons[data.reason] || 'Connection refused.');
        break;
      }
      case 'bye':
        this._end(data.reason === 'closed-by-host' ? 'The remote user ended the session.' : data.reason === 'host-shutdown' ? 'The remote device shut down Velora.' : 'Session ended by the remote device.');
        break;
      default:
    }
  }

  onRelayFail() {
    this._onAttemptError('Device is offline');
  }

  // ------------------------------------------------------------ WebRTC
  _createPeer() {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) api.invoke('signal:send', this.peerId, { k: 'ice', sid: this.sid, candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      this.stream = e.streams[0] || new MediaStream([e.track]);
      this.emit('stream', this.stream);
    };
    pc.ondatachannel = (e) => {
      if (e.channel.label === 'control') this._setupControl(e.channel);
      if (e.channel.label === 'files') {
        this.filesDc = e.channel;
        this.files = new FileTransferPeer(e.channel, { role: 'client', fs: localFs, onEvent: (t) => this._onTransfer(t) });
        e.channel.onopen = () => this.emit('files-ready');
      }
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (pc !== this.pc) return;
      if (st === 'connected') this._onConnected();
      else if (st === 'failed') this._scheduleReconnect('Connection lost');
      else if (st === 'disconnected') {
        this.setState('unstable', 'Connection unstable…');
        clearTimeout(this.discTimer);
        this.discTimer = setTimeout(() => {
          if (this.pc === pc && pc.connectionState !== 'connected') this._scheduleReconnect('Connection lost');
        }, 5000);
      }
    };
  }

  async _onOffer(sdp) {
    if (!this.pc) return;
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    this.remoteSet = true;
    for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    api.invoke('signal:send', this.peerId, { k: 'answer', sid: this.sid, sdp: this.pc.localDescription.sdp });
  }

  _setupControl(dc) {
    this.control = dc;
    dc.onopen = () => {
      this.send({ t: 'quality', preset: this.quality });
      this._startStats();
    };
    dc.onmessage = (e) => this._onControl(e.data);
    dc.onclose = () => {
      if (this.control === dc && !this.closedByUser && this.state !== 'ended') this._scheduleReconnect('Connection lost');
    };
  }

  _onConnected() {
    clearTimeout(this.attemptTimer);
    clearTimeout(this.discTimer);
    const wasReconnect = this.attempt > 0;
    this.attempt = 0;
    this.setState('connected', wasReconnect ? 'Reconnected' : 'Connected');
    if (!this.everConnected) {
      this.everConnected = true;
      this.connectedAt = Date.now();
      api.invoke('devices:record-outgoing', this.peerId, this.hostName);
      api.invoke('devices:history-add', { peerId: this.peerId, peerName: this.hostName, start: Date.now(), method: this.method, result: 'active' })
        .then((id) => { this.historyId = id; });
    }
    if (wasReconnect) this.emit('notice', { level: 'ok', text: 'Reconnected.' });
  }

  _onControl(raw) {
    const m = this.reasm.push(raw);
    if (!m) return;
    switch (m.t) {
      case 'info':
        this.displays = m.displays || [];
        this.activeDisplay = m.active;
        this.permissions = m.permissions || this.permissions;
        this.hostName = m.hostName || this.hostName;
        this.hostOs = m.os;
        this.emit('info');
        break;
      case 'perm':
        this.permissions = m.permissions || {};
        if (m.resume) this.resume = m.resume;
        this.emit('info');
        this.emit('notice', { level: 'warn', text: 'The remote user changed your permissions.' });
        break;
      case 'clip':
        if (this.clipboardEnabled && this.permissions.clipboard) api.invoke('client:clipboard-apply', m.content);
        break;
      case 'pong':
        this.stats.rtt = Math.round(performance.now() - m.ts);
        break;
      case 'notice':
        this.emit('notice', { level: m.level || 'info', text: m.text });
        break;
      case 'bye':
        this._end('The remote user ended the session.');
        break;
      default:
    }
  }

  send(msg) {
    if (this.control && this.control.readyState === 'open') return sendJson(this.control, msg);
    return false;
  }

  sendInput(msg) {
    if (this.state !== 'connected' || !this.permissions.control) return;
    this.send(msg);
  }

  setQuality(preset) {
    this.quality = preset;
    this.send({ t: 'quality', preset });
  }

  switchDisplay(id) { this.send({ t: 'display', id }); }

  setClipboard(enabled) {
    this.clipboardEnabled = enabled;
    this.emit('info');
  }

  pushClipboard(content) {
    if (this.clipboardEnabled && this.permissions.clipboard && this.state === 'connected') this.send({ t: 'clip', content });
  }

  _startStats() {
    clearInterval(this.statsTimer);
    let last = null;
    this.statsTimer = setInterval(async () => {
      if (!this.pc) return;
      this.send({ t: 'ping', ts: performance.now() });
      try {
        const report = await this.pc.getStats();
        report.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') {
            if (last) {
              const dt = (r.timestamp - last.timestamp) / 1000;
              this.stats.kbps = Math.round(((r.bytesReceived - last.bytesReceived) * 8) / dt / 1000);
              this.stats.fps = Math.round((r.framesDecoded - last.framesDecoded) / dt);
            }
            this.stats.width = r.frameWidth || 0;
            this.stats.height = r.frameHeight || 0;
            const codec = r.codecId && report.get(r.codecId);
            this.stats.codec = codec ? codec.mimeType.replace('video/', '') : '';
            last = r;
          }
        });
        this.emit('stats', this.stats);
      } catch { /* ignore */ }
    }, 1000);
  }

  // ------------------------------------------------------------ transfers
  _onTransfer(t) {
    this.transfers.set(t.tid, t);
    this.emit('transfer', t);
  }

  // ------------------------------------------------------------ reconnect / close
  _scheduleReconnect(reason) {
    if (this.closedByUser || this.state === 'ended' || this.state === 'failed') return;
    if (!this.everConnected) return this._fail(reason);
    if (this.reconnectTimer) return undefined;
    this._teardownPeer({ notifyHost: true });
    this.attempt += 1;
    if (this.attempt > MAX_RECONNECT_ATTEMPTS) return this._fail('Could not reconnect.');
    const delay = Math.min(10000, 700 * 2 ** (this.attempt - 1));
    this.setState('reconnecting', `${reason}. Reconnecting in ${Math.ceil(delay / 1000)}s (attempt ${this.attempt})…`);
    this.emit('reconnecting', { attempt: this.attempt, delay });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser && this.state !== 'ended') this.connect();
    }, delay);
    return undefined;
  }

  /** Manual retry after a failure. */
  retry() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.attempt = this.everConnected ? 1 : 0;
    this.connect();
  }

  _teardownPeer({ notifyHost = false } = {}) {
    clearInterval(this.statsTimer);
    clearTimeout(this.discTimer);
    if (notifyHost && this.sid) api.invoke('signal:send', this.peerId, { k: 'bye', sid: this.sid, reconnecting: true });
    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      try { pc.close(); } catch { /* ignore */ }
    }
    this.control = null;
    this.files = null;
    this.challenge = null;
  }

  _closeHistory(result) {
    if (this.historyId) {
      api.invoke('devices:history-update', this.historyId, { end: Date.now(), result });
      this.historyId = null;
    }
  }

  _end(message) {
    clearTimeout(this.attemptTimer);
    clearTimeout(this.reconnectTimer);
    this._teardownPeer();
    this.resume = null;
    this.setState('ended', message);
    this._closeHistory('ended');
  }

  close() {
    this.closedByUser = true;
    clearTimeout(this.attemptTimer);
    clearTimeout(this.reconnectTimer);
    if (this.sid && this.state !== 'ended' && this.state !== 'failed') {
      this.send({ t: 'kr' });
      api.invoke('signal:send', this.peerId, { k: 'bye', sid: this.sid });
    }
    this._teardownPeer();
    this._closeHistory('closed');
    this.setState('ended', 'Session closed.');
  }
}
