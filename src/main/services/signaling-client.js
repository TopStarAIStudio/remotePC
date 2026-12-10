'use strict';
/**
 * Connection to the rendezvous server. Registers this device (signed
 * challenge), relays signaling messages, and reconnects automatically
 * with exponential backoff whenever the connection drops.
 */
const { EventEmitter } = require('events');
const WebSocket = require('ws');

class SignalingClient extends EventEmitter {
  constructor(identity, { name }) {
    super();
    this.identity = identity;
    this.name = name;
    this.url = null;
    this.ws = null;
    this.state = 'offline'; // offline | connecting | online
    this.attempt = 0;
    this.timer = null;
    this.stopped = true;
    this.presenceWaiters = new Map();
    this.ridSeq = 0;
    this.lastError = null;
  }

  start(url) {
    this.url = url;
    this.stopped = false;
    this._connect();
  }

  restart(url) {
    this.stop();
    this.start(url);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.ws) { try { this.ws.terminate(); } catch { /* ignore */ } }
    this.ws = null;
    this._setState('offline');
  }

  rename(name) {
    this.name = name;
    this._send({ t: 'rename', name });
  }

  _setState(s) {
    if (this.state !== s) {
      this.state = s;
      this.emit('state', s);
    }
  }

  _connect() {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this._setState('connecting');
    let ws;
    try {
      ws = new WebSocket(this.url, { handshakeTimeout: 8000, maxPayload: 512 * 1024 });
    } catch (e) {
      this.lastError = e.message;
      return this._scheduleReconnect();
    }
    this.ws = ws;
    let pingTimer = null;

    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'hello', pub: this.identity.publicKeyB64, name: this.name }));
      pingTimer = setInterval(() => { try { ws.ping(); } catch { /* ignore */ } }, 20000);
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      switch (msg.t) {
        case 'challenge': {
          const sig = this.identity.sign(Buffer.from(msg.nonce, 'base64')).toString('base64');
          ws.send(JSON.stringify({ t: 'auth', sig }));
          break;
        }
        case 'registered':
          if (msg.id !== this.identity.id) {
            this.lastError = 'Server assigned an unexpected ID';
            ws.close();
            return;
          }
          this.attempt = 0;
          this.lastError = null;
          this._setState('online');
          break;
        case 'relay':
          this.emit('relay', msg.from, msg.data || {}, msg.fromName);
          break;
        case 'relay-fail':
          this.emit('relay-fail', msg.to, msg.sid, msg.reason);
          break;
        case 'presence': {
          const w = this.presenceWaiters.get(msg.rid);
          if (w) { this.presenceWaiters.delete(msg.rid); w(msg.online || {}); }
          break;
        }
        case 'error':
          this.lastError = msg.code;
          this.emit('server-error', msg.code);
          break;
        default:
      }
    });

    const onDown = (err) => {
      clearInterval(pingTimer);
      if (err && err.message) this.lastError = err.message;
      if (this.ws !== ws) return;
      this.ws = null;
      this._setState('offline');
      this._scheduleReconnect();
    };
    ws.on('close', () => onDown());
    ws.on('error', (e) => onDown(e));
  }

  _scheduleReconnect() {
    if (this.stopped) return;
    const delay = Math.min(15000, 500 * 2 ** this.attempt) + Math.floor(Math.random() * 300);
    this.attempt += 1;
    this._setState('connecting');
    this.timer = setTimeout(() => this._connect(), delay);
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state === 'online') {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  relay(to, data) {
    return this._send({ t: 'relay', to, data });
  }

  presence(ids) {
    return new Promise((resolve) => {
      const rid = ++this.ridSeq;
      if (!this._send({ t: 'presence', ids, rid })) return resolve({});
      this.presenceWaiters.set(rid, resolve);
      setTimeout(() => {
        if (this.presenceWaiters.delete(rid)) resolve({});
      }, 4000);
    });
  }
}

module.exports = { SignalingClient };
