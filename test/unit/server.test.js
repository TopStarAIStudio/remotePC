'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const WebSocket = require('ws');
const { createRendezvousServer } = require('../../server/lib/rendezvous-server');
const { deriveId } = require('../../src/shared/id');

function device() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { privateKey, der, id: deriveId(der) };
}

/** Connects and completes the signed handshake; `forge` signs with a different key. */
function connect(url, dev, { forge = false } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', pub: dev.der.toString('base64'), name: 'unit' })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'challenge') {
        const key = forge ? crypto.generateKeyPairSync('ed25519').privateKey : dev.privateKey;
        ws.send(JSON.stringify({ t: 'auth', sig: crypto.sign(null, Buffer.from(m.nonce, 'base64'), key).toString('base64') }));
      } else if (m.t === 'registered') resolve({ ws, id: m.id, inbox });
      else inbox.push(m);
    });
    ws.on('close', (code) => reject(new Error(`closed ${code}`)));
    ws.on('error', reject);
  });
}

const next = (c, t) => new Promise((resolve) => {
  const check = () => {
    const i = c.inbox.findIndex((m) => m.t === t);
    if (i >= 0) return resolve(c.inbox.splice(i, 1)[0]);
    setTimeout(check, 10);
  };
  check();
});

test('rendezvous server: signed registration, relay, presence, forgery rejected', async () => {
  const server = createRendezvousServer({ port: 0, host: '127.0.0.1' });
  const port = await server.ready;
  const url = `ws://127.0.0.1:${port}`;
  try {
    const a = device(); const b = device();
    const ca = await connect(url, a);
    const cb = await connect(url, b);
    assert.equal(ca.id, a.id);
    assert.equal(cb.id, b.id);

    ca.ws.send(JSON.stringify({ t: 'relay', to: b.id, data: { k: 'req', sid: 'x1' } }));
    const got = await next(cb, 'relay');
    assert.equal(got.from, a.id, 'server stamps the verified sender id');
    assert.deepEqual(got.data, { k: 'req', sid: 'x1' });

    ca.ws.send(JSON.stringify({ t: 'relay', to: '999999999', data: { sid: 'x2' } }));
    const fail = await next(ca, 'relay-fail');
    assert.equal(fail.reason, 'offline');

    ca.ws.send(JSON.stringify({ t: 'presence', ids: [b.id, '999999999'], rid: 7 }));
    const pr = await next(ca, 'presence');
    assert.deepEqual(pr.online, { [b.id]: true, 999999999: false });

    // someone claiming b's public key without the private key is refused
    await assert.rejects(connect(url, b, { forge: true }), /closed 4004/);

    // unregistered sockets cannot relay
    const raw = new WebSocket(url);
    await new Promise((r) => raw.on('open', r));
    raw.send(JSON.stringify({ t: 'relay', to: b.id, data: {} }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(cb.inbox.filter((m) => m.t === 'relay').length, 0);
    raw.close();
    ca.ws.close(); cb.ws.close();
  } finally {
    await server.close();
  }
});
