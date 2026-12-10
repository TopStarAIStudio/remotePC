'use strict';
/**
 * Decides which rendezvous server this device uses.
 *
 *  - mode "auto" (LAN): listen for discovery beacons; join the oldest
 *    rendezvous server on the network, or host an embedded one if none is
 *    found. If two devices both host, the younger one steps down so the
 *    network converges on a single server.
 *  - mode "custom": connect to a user-provided URL (internet / self-hosted
 *    deployments), optionally also hosting an embedded server for others.
 */
const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');
const { createRendezvousServer } = require('../../../server/lib/rendezvous-server');
const P = require('../../shared/protocol');

const DISCOVERY_WAIT_MS = 2500;
const BEACON_TTL_MS = 10000;

class NetworkManager extends EventEmitter {
  constructor({ settings, signaling, identity, log }) {
    super();
    this.settings = settings;
    this.signaling = signaling;
    this.identity = identity;
    this.log = log || (() => {});
    this.server = null;
    this.serverSince = 0;
    this.beacons = new Map(); // key ip:port -> {ip, port, host, id, since, seen}
    this.listener = null;
    this.beaconSender = null;
    this.beaconTimer = null;
    this.role = 'none';
    this.url = null;
    this.offlineTimer = null;
    this.electing = false;
    this.overrideUrl = process.env.VELORA_SERVER_URL || null;

    this.failedUrls = new Map(); // url -> time it last failed (skipped for a while)
    this.signaling.on('state', (s) => {
      if (s === 'online') {
        clearTimeout(this.offlineTimer);
        this.offlineTimer = null;
      } else if (this.mode() === 'auto' && this.role === 'client' && !this.offlineTimer) {
        // our relay is unreachable: try another address / re-elect after a grace period
        this.offlineTimer = setTimeout(() => {
          this.offlineTimer = null;
          if (this.signaling.state === 'online') return;
          if (this.url) this.failedUrls.set(this.url, Date.now());
          this.elect();
        }, 6000);
      }
      this.emitStatus();
    });
  }

  mode() { return this.overrideUrl ? 'custom' : this.settings.get('network.mode') || 'auto'; }

  status() {
    return {
      mode: this.mode(),
      role: this.role,
      url: this.url,
      signaling: this.signaling.state,
      lastError: this.signaling.lastError,
      hostingPort: this.server ? this.server.port : null,
      discovered: this.discovered(),
      lanAddresses: lanAddresses(),
    };
  }

  emitStatus() { this.emit('status', this.status()); }

  discovered() {
    const now = Date.now();
    return [...this.beacons.values()].filter((b) => now - b.seen < BEACON_TTL_MS)
      .map(({ ip, port, host, since, id }) => ({ ip, port, host, since, id, url: `ws://${ip}:${port}` }));
  }

  async start() {
    this.startListener();
    await this.apply();
  }

  /** (Re)applies network settings. */
  async apply() {
    clearTimeout(this.offlineTimer);
    if (this.mode() === 'custom') {
      const url = this.overrideUrl || this.settings.get('network.serverUrl');
      if (this.settings.get('network.embeddedServer') && !this.overrideUrl) await this.startServer();
      else await this.stopServer();
      this.connect(url, 'client');
    } else {
      await this.elect();
    }
  }

  async elect() {
    if (this.electing || this.mode() !== 'auto') return;
    this.electing = true;
    try {
      if (!this.server) {
        this.log('auto: waiting for LAN beacons');
        await delay(DISCOVERY_WAIT_MS);
      }
      const best = this.bestRemote();
      if (best && (!this.server || this.outranks(best))) {
        await this.stopServer();
        this.connect(`ws://${best.ip}:${best.port}`, 'client');
        return;
      }
      if (!this.server) {
        const ok = await this.startServer();
        if (!ok) {
          // port taken (another Velora on this machine already hosts): use it.
          this.connect(`ws://127.0.0.1:${this.port()}`, 'client');
          return;
        }
      }
      this.connect(`ws://127.0.0.1:${this.server.port}`, 'server');
    } finally {
      this.electing = false;
    }
  }

  port() { return Number(this.settings.get('network.embeddedPort')) || P.DEFAULT_PORT; }

  /**
   * Picks the oldest announced server, and for it the most reachable address:
   * one on a subnet shared with a local interface, then loopback (same PC),
   * then anything else. Addresses that recently failed are skipped.
   */
  bestRemote() {
    const now = Date.now();
    const list = this.discovered().filter((b) => b.id !== this.identity.id);
    list.sort((a, b) => (a.since - b.since) || String(a.id).localeCompare(String(b.id)));
    if (!list.length) return null;
    const leader = list[0];
    const candidates = list.filter((b) => b.id === leader.id && b.since === leader.since);
    const fresh = candidates.filter((b) => !(now - (this.failedUrls.get(b.url) || 0) < 30000));
    const pool = fresh.length ? fresh : candidates;
    pool.sort((a, b) => reachScore(a.ip) - reachScore(b.ip));
    return pool[0];
  }

  /** True when a remote server should win over ours (older, or same age and lower id). */
  outranks(b) {
    if (!this.server) return true;
    if (b.since !== this.serverSince) return b.since < this.serverSince;
    return String(b.id) < String(this.identity.id);
  }

  connect(url, role) {
    this.role = role;
    if (this.url !== url || this.signaling.stopped) {
      this.url = url;
      this.log(`signaling -> ${url} (${role})`);
      this.signaling.restart(url);
    }
    this.emitStatus();
  }

  async startServer() {
    if (this.server) return true;
    const srv = createRendezvousServer({ port: this.port(), host: '0.0.0.0', discovery: false, logger: this.log });
    try {
      await srv.ready;
    } catch (e) {
      this.log(`embedded server unavailable: ${e.message}`);
      return false;
    }
    this.server = srv;
    this.serverSince = Date.now();
    this.startBeacon();
    this.log(`embedded rendezvous server on :${srv.port}`);
    this.emitStatus();
    return true;
  }

  async stopServer() {
    clearInterval(this.beaconTimer);
    this.beaconTimer = null;
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    await s.close();
    this.emitStatus();
  }

  startListener() {
    if (this.listener || !this.settings.get('network.lanDiscovery')) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (e) => this.log(`discovery listener: ${e.message}`));
    sock.on('message', (buf, rinfo) => {
      let m;
      try { m = JSON.parse(buf.toString()); } catch { return; }
      if (!m || m.m !== P.DISCOVERY_MAGIC || !m.port) return;
      if (m.id && m.id === this.identity.id) return;
      const key = `${rinfo.address}:${m.port}`;
      const isNew = !this.beacons.has(key);
      this.beacons.set(key, { ip: rinfo.address, port: m.port, host: m.host, id: m.id || null, since: Number(m.since) || 0, seen: Date.now() });
      if (isNew) this.emitStatus();
      // converge: step down if an older server is announced
      if (this.mode() === 'auto' && this.server && this.outranks(this.beacons.get(key))) this.elect();
    });
    sock.bind(P.DISCOVERY_PORT, () => {});
    this.listener = sock;
  }

  startBeacon() {
    clearInterval(this.beaconTimer);
    if (!this.beaconSender) {
      this.beaconSender = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.beaconSender.on('error', () => {});
      this.beaconSender.bind(() => { try { this.beaconSender.setBroadcast(true); } catch { /* ignore */ } });
    }
    const send = () => {
      if (!this.server) return;
      const payload = Buffer.from(JSON.stringify({ m: P.DISCOVERY_MAGIC, port: this.server.port, host: os.hostname(), id: this.identity.id, since: this.serverSince }));
      for (const addr of broadcastAddresses()) {
        try { this.beaconSender.send(payload, P.DISCOVERY_PORT, addr, () => {}); } catch { /* ignore */ }
      }
    };
    setTimeout(send, 300);
    this.beaconTimer = setInterval(send, 3000);
  }

  async shutdown() {
    clearTimeout(this.offlineTimer);
    this.signaling.stop();
    await this.stopServer();
    try { this.listener && this.listener.close(); } catch { /* ignore */ }
    try { this.beaconSender && this.beaconSender.close(); } catch { /* ignore */ }
  }
}

/** Lower is better: same subnet as a local interface, then loopback, then the rest. */
function reachScore(ip) {
  if (ip.startsWith('127.')) return 1;
  const parts = ip.split('.').map(Number);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      const a = ni.address.split('.').map(Number);
      const m = ni.netmask.split('.').map(Number);
      if (a.every((b, i) => (b & m[i]) === (parts[i] & m[i]))) {
        // benchmark / VPN-TUN ranges are reachable locally but rarely from other PCs
        return ip.startsWith('198.18.') || ip.startsWith('198.19.') ? 0.5 : 0;
      }
    }
  }
  return 2;
}

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
  }
  return out;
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
  out.add('127.255.255.255');
  return [...out];
}

module.exports = { NetworkManager };
