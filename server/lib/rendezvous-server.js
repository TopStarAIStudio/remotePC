'use strict';
/**
 * Velora rendezvous server.
 *
 * Responsibilities:
 *  - Registers devices: each device proves ownership of an Ed25519 key by
 *    signing a random challenge; its ID is derived from that key.
 *  - Relays signaling messages (session requests, auth, SDP, ICE) between
 *    registered devices. Screen/input data never passes through the server:
 *    it flows peer-to-peer over DTLS-encrypted WebRTC.
 *  - Answers presence queries for the device list.
 *  - Optionally broadcasts a LAN discovery beacon.
 */
const crypto = require('crypto');
const dgram = require('dgram');
const os = require('os');
const { WebSocketServer } = require('ws');
const { deriveId } = require('../../src/shared/id');
const P = require('../../src/shared/protocol');

const HEARTBEAT_MS = 15000;
const AUTH_TIMEOUT_MS = 10000;
const RATE_PER_SEC = 200; // relayed messages per second per connection (ICE bursts)

function createRendezvousServer(opts = {}) {
  const log = opts.logger || (() => {});
  const clients = new Map(); // id -> ws
  let beaconTimer = null;
  let beaconSocket = null;

  const wss = new WebSocketServer({
    port: opts.port ?? P.DEFAULT_PORT,
    host: opts.host || '0.0.0.0',
    maxPayload: P.MAX_MESSAGE_BYTES,
  });

  const ready = new Promise((resolve, reject) => {
    wss.once('listening', () => resolve(wss.address().port));
    wss.once('error', reject);
  });

  function send(ws, msg) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.deviceId = null;
    ws.tokens = RATE_PER_SEC;
    ws.lastRefill = Date.now();
    ws.remote = req.socket.remoteAddress;
    ws.on('pong', () => { ws.isAlive = true; });

    const authTimer = setTimeout(() => {
      if (!ws.deviceId) ws.close(4001, 'auth timeout');
    }, AUTH_TIMEOUT_MS);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return ws.close(4002, 'bad json'); }
      if (!msg || typeof msg.t !== 'string') return;

      // ---- registration handshake ----
      if (msg.t === 'hello') {
        try {
          const der = Buffer.from(String(msg.pub || ''), 'base64');
          ws.pubKey = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
          if (ws.pubKey.asymmetricKeyType !== 'ed25519') throw new Error('key type');
          ws.pendingId = deriveId(der);
          ws.name = String(msg.name || 'Unknown device').slice(0, 64);
          ws.nonce = crypto.randomBytes(32);
          send(ws, { t: 'challenge', nonce: ws.nonce.toString('base64'), v: P.PROTOCOL_VERSION });
        } catch {
          send(ws, { t: 'error', code: 'bad-key' });
          ws.close(4003, 'bad key');
        }
        return;
      }
      if (msg.t === 'auth') {
        if (!ws.nonce || !ws.pubKey) return;
        const ok = crypto.verify(null, ws.nonce, ws.pubKey, Buffer.from(String(msg.sig || ''), 'base64'));
        ws.nonce = null;
        if (!ok) {
          send(ws, { t: 'error', code: 'bad-signature' });
          return ws.close(4004, 'bad signature');
        }
        const id = ws.pendingId;
        const existing = clients.get(id);
        if (existing && existing !== ws) {
          // Same key re-connecting (e.g. after a network change): replace the stale socket.
          existing.replaced = true;
          existing.close(4005, 'replaced');
        }
        ws.deviceId = id;
        clients.set(id, ws);
        clearTimeout(authTimer);
        send(ws, { t: 'registered', id });
        log(`registered ${id} (${ws.name}) from ${ws.remote}`);
        return;
      }

      if (!ws.deviceId) return; // everything below requires registration

      // ---- rate limiting ----
      const now = Date.now();
      ws.tokens = Math.min(RATE_PER_SEC, ws.tokens + ((now - ws.lastRefill) / 1000) * RATE_PER_SEC);
      ws.lastRefill = now;
      if (ws.tokens < 1) return send(ws, { t: 'error', code: 'rate-limited' });
      ws.tokens -= 1;

      if (msg.t === 'relay') {
        const target = clients.get(String(msg.to || ''));
        if (!target || target.readyState !== 1) {
          return send(ws, { t: 'relay-fail', to: msg.to, sid: msg.data && msg.data.sid, reason: 'offline' });
        }
        send(target, { t: 'relay', from: ws.deviceId, fromName: ws.name, data: msg.data });
        return;
      }
      if (msg.t === 'presence') {
        const ids = Array.isArray(msg.ids) ? msg.ids.slice(0, 500) : [];
        const online = {};
        for (const id of ids) online[id] = clients.has(String(id));
        return send(ws, { t: 'presence', online, rid: msg.rid });
      }
      if (msg.t === 'rename') {
        ws.name = String(msg.name || ws.name).slice(0, 64);
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (ws.deviceId && clients.get(ws.deviceId) === ws) {
        clients.delete(ws.deviceId);
        log(`offline ${ws.deviceId}`);
      }
    });
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, HEARTBEAT_MS);

  if (opts.discovery) {
    ready.then((port) => {
      beaconSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      beaconSocket.on('error', () => {});
      beaconSocket.bind(() => {
        try { beaconSocket.setBroadcast(true); } catch { /* ignore */ }
        const payload = Buffer.from(JSON.stringify({ m: P.DISCOVERY_MAGIC, port, host: os.hostname(), since: 0, id: 'standalone' }));
        const beacon = () => {
          for (const addr of broadcastAddresses()) {
            beaconSocket.send(payload, P.DISCOVERY_PORT, addr, () => {});
          }
        };
        beacon();
        beaconTimer = setInterval(beacon, 3000);
      });
    }).catch(() => {});
  }

  return {
    ready,
    get port() { return wss.address() && wss.address().port; },
    get onlineCount() { return clients.size; },
    close() {
      clearInterval(heartbeat);
      clearInterval(beaconTimer);
      try { beaconSocket && beaconSocket.close(); } catch { /* ignore */ }
      for (const ws of wss.clients) ws.terminate();
      return new Promise((r) => wss.close(() => r()));
    },
  };
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      const ip = ni.address.split('.').map(Number);
      const mask = ni.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  }
  return [...out];
}

module.exports = { createRendezvousServer };
