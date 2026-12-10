'use strict';
/**
 * Zero-configuration LAN mode: no server URL is given. The first instance
 * hosts the embedded rendezvous server and announces it; the second one
 * discovers it and joins, so the two devices can reach each other.
 */
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { launch, close } = require('./helpers');

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });
}

test('auto mode: devices elect a LAN relay and connect to each other', async (t) => {
  if (!(await portFree(21118))) { t.skip('port 21118 is in use on this machine'); return; }
  let X; let Y;
  try {
    X = await launch('lanX', undefined);
    const sx = await X.win.evaluate(() => window.velora.invoke('net:status'));
    assert.equal(sx.mode, 'auto');
    assert.equal(sx.role, 'server');
    Y = await launch('lanY', undefined);
    const sy = await Y.win.evaluate(() => window.velora.invoke('net:status'));
    assert.equal(sy.role, 'client');
    assert.equal(sy.signaling, 'online');
    console.log('Y joined', sy.url, 'discovered', JSON.stringify(sy.discovered));

    await X.win.evaluate((pw) => window.velora.invoke('settings:set-password', pw), 'lan-pass-123');
    const key = await Y.win.evaluate((id) => window.__velora.sessions.open(id, { password: 'lan-pass-123' }).key, X.info.id);
    await Y.win.waitForFunction((k) => window.__velora.sessions.get(k).state === 'connected', key, { timeout: 30000 });
    await Y.win.waitForFunction((k) => document.querySelector(`.session-pane[data-key="${k}"] video`).videoWidth > 0, key, { timeout: 20000 });
  } finally {
    await close(Y);
    await close(X);
  }
});
