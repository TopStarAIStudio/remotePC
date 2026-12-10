'use strict';
/**
 * End-to-end tests: real Velora instances (separate device identities) talk
 * through a real rendezvous server and establish real WebRTC sessions.
 * NOTE: the input test moves the real mouse cursor briefly.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startServer, launch, close, findWindow, sleep, tmpDir } = require('./helpers');

const PASSWORD = 'correct-horse-42';
let srv; let A; let B; let C;

/** Opens a session from `viewer` to `host` and returns its key. */
async function openSession(viewer, host, password) {
  return viewer.win.evaluate(([id, pw]) => window.__velora.sessions.open(id, { password: pw }).key, [host.info.id, password || '']);
}

function sessionState(viewer, key) {
  return viewer.win.evaluate((k) => {
    const s = window.__velora.sessions.get(k);
    return s ? { state: s.state, detail: s.detail, permissions: s.permissions, displays: s.displays, active: s.activeDisplay, attempt: s.attempt } : null;
  }, key);
}

async function waitState(viewer, key, state, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await sessionState(viewer, key);
    if (last && last.state === state) return last;
    await sleep(200);
  }
  throw new Error(`session ${key} did not reach ${state}; last=${JSON.stringify(last)}`);
}

async function waitVideo(viewer, key, timeout = 20000) {
  return viewer.win.waitForFunction((k) => {
    const v = document.querySelector(`.session-pane[data-key="${k}"] video`);
    return v && v.videoWidth > 0 && v.readyState >= 2 ? { w: v.videoWidth, h: v.videoHeight } : null;
  }, key, { timeout }).then((h) => h.jsonValue());
}

const hostSessions = (host) => host.win.evaluate(() => window.velora.invoke('host:list'));

test.before(async () => {
  srv = await startServer();
  [A, B, C] = await Promise.all([launch('A', srv.url), launch('B', srv.url), launch('C', srv.url)]);
  await B.win.evaluate((pw) => window.velora.invoke('settings:set-password', pw), PASSWORD);
});

test.after(async () => {
  await Promise.all([close(A), close(B), close(C)]);
  if (srv) await srv.server.close();
});

test('devices get distinct, stable 9-digit IDs', async () => {
  for (const x of [A, B, C]) assert.match(x.info.id, /^[1-9]\d{8}$/);
  assert.equal(new Set([A.info.id, B.info.id, C.info.id]).size, 3);
  const presence = await A.win.evaluate((ids) => window.velora.invoke('signal:presence', ids), [B.info.id, '123456789']);
  assert.equal(presence[B.info.id], true);
  assert.equal(presence['123456789'], false);
});

test('wrong unattended password is rejected', async () => {
  const key = await openSession(A, B, 'wrong-password');
  // falls back to asking the owner: a consent window appears on B
  await waitState(A, key, 'waiting');
  const consent = await findWindow(B.app, 'consent.html');
  await consent.click('#reject');
  const st = await waitState(A, key, 'failed');
  assert.match(st.detail, /declined/i);
  await A.win.evaluate((k) => window.__velora.sessions.close(k), key);
});

let mainKey;
test('unattended password session streams the remote screen', async () => {
  mainKey = await openSession(A, B, PASSWORD);
  await waitState(A, mainKey, 'connected');
  const size = await waitVideo(A, mainKey);
  assert.ok(size.w >= 320 && size.h >= 200, `video ${size.w}x${size.h}`);
  const list = await hostSessions(B);
  assert.equal(list.length, 1);
  assert.equal(list[0].peerId, A.info.id);
  assert.equal(list[0].method, 'password');
  // the owner can see the session: indicator window is shown
  const indicator = await findWindow(B.app, 'indicator.html');
  await indicator.waitForSelector('.item', { timeout: 10000 });
  const text = await indicator.textContent('.item');
  assert.match(text, /Test-A/);
  // tray icon switches to the "being accessed" state
  const tray = (await B.win.evaluate(() => window.velora.invoke('diag:info'))).tray;
  assert.equal(tray.active, true);
  assert.match(tray.tooltip, /BEING ACCESSED by Test-A/);
});

test('multi-monitor: host reports every display and can switch', async () => {
  const st = await sessionState(A, mainKey);
  const displays = await B.app.evaluate(({ screen }) => screen.getAllDisplays().length);
  await A.win.waitForFunction((k) => window.__velora.sessions.get(k).displays.length > 0, mainKey);
  const s2 = await sessionState(A, mainKey);
  assert.equal(s2.displays.length, displays);
  if (displays > 1) {
    const other = s2.displays.find((d) => d.id !== s2.active);
    await A.win.evaluate(([k, id]) => window.__velora.sessions.get(k).switchDisplay(id), [mainKey, other.id]);
    await A.win.waitForFunction(([k, id]) => window.__velora.sessions.get(k).activeDisplay === id, [mainKey, other.id], { timeout: 10000 });
    const size = await waitVideo(A, mainKey);
    assert.ok(Math.abs(size.w - other.width) <= 2, `switched video width ${size.w} vs ${other.width}`);
    // switch back to primary for the input test
    await A.win.evaluate(([k, id]) => window.__velora.sessions.get(k).switchDisplay(id), [mainKey, st.active || s2.active]);
    await A.win.waitForFunction(([k, id]) => window.__velora.sessions.get(k).activeDisplay === id, [mainKey, s2.active], { timeout: 10000 });
  }
});

test('remote mouse control moves the host cursor precisely', async () => {
  const rect = await B.app.evaluate(({ screen }) => screen.dipToScreenRect(null, screen.getPrimaryDisplay().bounds));
  // Both "computers" share one desktop here: keep the viewer window away from the
  // injected cursor so it doesn't capture it as local mouse input (feedback loop).
  const prevBounds = await A.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/'));
    const b = w.getBounds();
    w.setBounds({ x: -20000, y: -20000, width: b.width, height: b.height });
    return b;
  });
  const original = await B.win.evaluate(() => window.velora.invoke('diag:cursor'));
  for (const [nx, ny] of [[0.25, 0.5], [0.75, 0.25]]) {
    await A.win.evaluate(([k, x, y]) => window.__velora.sessions.get(k).sendInput({ t: 'mm', x, y }), [mainKey, nx, ny]);
    const expected = { x: Math.floor(rect.x + nx * rect.width), y: Math.floor(rect.y + ny * rect.height) };
    let pos;
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      pos = await B.win.evaluate(() => window.velora.invoke('diag:cursor'));
      if (Math.abs(pos.x - expected.x) <= 1 && Math.abs(pos.y - expected.y) <= 1) break;
    }
    assert.ok(Math.abs(pos.x - expected.x) <= 1 && Math.abs(pos.y - expected.y) <= 1, `cursor ${JSON.stringify(pos)} expected ${JSON.stringify(expected)}`);
  }
  await A.win.evaluate(([k, p, r]) => window.__velora.sessions.get(k).sendInput({ t: 'mm', x: (p.x - r.x) / r.width, y: (p.y - r.y) / r.height }), [mainKey, original, rect]);
  const stats = await B.win.evaluate(() => window.velora.invoke('diag:info'));
  assert.ok(stats.host.inputEvents >= 2);
  await A.app.evaluate(({ BrowserWindow }, b) => {
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/')).setBounds(b);
  }, prevBounds);
});

test('keyboard events are injected (key down/up reach the host)', async () => {
  const before = (await B.win.evaluate(() => window.velora.invoke('diag:info'))).host.inputEvents;
  // Shift is harmless wherever focus is
  await A.win.evaluate((k) => {
    const s = window.__velora.sessions.get(k);
    s.sendInput({ t: 'kd', code: 'ShiftLeft' });
    s.sendInput({ t: 'ku', code: 'ShiftLeft' });
  }, mainKey);
  await B.win.waitForFunction((n) => window.velora.invoke('diag:info').then((d) => d.host.inputEvents >= n + 2), before, { timeout: 5000 });
});

test('file transfer: upload to host and download from host', async () => {
  const srcDir = tmpDir('src');
  const upFile = path.join(srcDir, 'upload test.bin');
  const payload = crypto.randomBytes(3 * 1024 * 1024 + 123);
  fs.writeFileSync(upFile, payload);
  const hostInbox = path.join(B.userData, 'inbox');

  const up = await A.win.evaluate(async ([k, file, dir]) => {
    const s = window.__velora.sessions.get(k);
    await new Promise((r) => (s.files && s.filesDc.readyState === 'open' ? r() : s.addEventListener('files-ready', r, { once: true })));
    return new Promise((resolve, reject) => {
      s.addEventListener('transfer', (e) => {
        if (e.detail.state === 'completed') resolve(e.detail);
        if (e.detail.state === 'failed') reject(new Error(e.detail.error));
      });
      s.files.upload(file, dir).catch(reject);
    });
  }, [mainKey, upFile, hostInbox]);
  const received = fs.readFileSync(path.join(hostInbox, 'upload test.bin'));
  assert.equal(crypto.createHash('sha256').update(received).digest('hex'), crypto.createHash('sha256').update(payload).digest('hex'));
  assert.equal(up.size, payload.length);

  // browse the host folder remotely
  const listing = await A.win.evaluate(([k, dir]) => window.__velora.sessions.get(k).files.list(dir), [mainKey, hostInbox]);
  assert.ok(listing.entries.some((e) => e.name === 'upload test.bin'));

  // download it back to A's receive folder
  const down = await A.win.evaluate(([k, p]) => {
    const s = window.__velora.sessions.get(k);
    return new Promise((resolve, reject) => {
      s.addEventListener('transfer', (e) => {
        if (e.detail.dir === 'down' && e.detail.state === 'completed') resolve(e.detail);
        if (e.detail.state === 'failed') reject(new Error(e.detail.error));
      });
      s.files.download(p, null);
    });
  }, [mainKey, path.join(hostInbox, 'upload test.bin')]);
  assert.ok(down.path.startsWith(path.join(A.userData, 'received')));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(down.path)).digest('hex'), crypto.createHash('sha256').update(payload).digest('hex'));
});

test('clipboard content is synchronized to the host', async () => {
  const before = (await B.win.evaluate(() => window.velora.invoke('diag:info'))).clipboard.received;
  const marker = `velora-clip-${Date.now()}`;
  await A.win.evaluate(([k, text]) => window.__velora.sessions.get(k).pushClipboard({ kind: 'text', data: text }), [mainKey, marker]);
  await B.win.waitForFunction((n) => window.velora.invoke('diag:info').then((d) => d.clipboard.received > n), before, { timeout: 5000 });
  const clip = await B.app.evaluate(({ clipboard }) => clipboard.readText());
  assert.equal(clip, marker);
});

test('owner can revoke control during a session', async () => {
  const [s] = await hostSessions(B);
  await B.win.evaluate((sid) => window.velora.invoke('host:set-permissions', sid, { control: false }), s.sid);
  await A.win.waitForFunction((k) => window.__velora.sessions.get(k).permissions.control === false, mainKey, { timeout: 5000 });
  const before = (await B.win.evaluate(() => window.velora.invoke('diag:info'))).host.inputEvents;
  // force-send even though the UI would block it: the host must still refuse
  await A.win.evaluate((k) => window.__velora.sessions.get(k).send({ t: 'mm', x: 0.5, y: 0.5 }), mainKey);
  await sleep(500);
  const after = (await B.win.evaluate(() => window.velora.invoke('diag:info'))).host.inputEvents;
  assert.equal(after, before);
  await B.win.evaluate((sid) => window.velora.invoke('host:set-permissions', sid, { control: true }), s.sid);
  await A.win.waitForFunction((k) => window.__velora.sessions.get(k).permissions.control === true, mainKey, { timeout: 5000 });
});

test('automatic reconnection after a network drop (no new approval needed)', async () => {
  const [s] = await hostSessions(B);
  await B.win.evaluate((sid) => window.velora.invoke('diag:simulate-drop', sid), s.sid);
  await waitState(A, mainKey, 'reconnecting', 15000);
  await waitState(A, mainKey, 'connected', 40000);
  await waitVideo(A, mainKey);
  const list = await hostSessions(B);
  assert.equal(list.length, 1);
  assert.equal(list[0].method, 'resume');
});

test('consent flow: owner approves with chosen permissions; multiple sessions in tabs and grid', async () => {
  const key2 = await openSession(A, C);
  await waitState(A, key2, 'waiting');
  const consent = await findWindow(C.app, 'consent.html');
  await consent.waitForSelector('#accept');
  await consent.click('[data-p="files"] + .track'); // turn file transfer off
  await consent.click('#accept');
  const st = await waitState(A, key2, 'connected');
  assert.equal(st.permissions.files, false);
  assert.equal(st.permissions.control, true);
  await waitVideo(A, key2);

  // two sessions -> two tabs
  await A.win.click('.nav-btn[data-nav="sessions"]');
  assert.equal(await A.win.locator('.tab').count(), 2);
  await A.win.click('[data-mode="grid"]');
  await A.win.waitForFunction(() => [...document.querySelectorAll('.grid-view.active .tile video')].filter((v) => v.videoWidth > 0).length === 2, null, { timeout: 15000 });
  // clicking a tile switches back to tab view on that session
  await A.win.click(`.tile[data-key="${key2}"]`);
  await A.win.waitForSelector(`.session-pane.active[data-key="${key2}"]`);

  // file transfer was not permitted: host refuses listing
  const err = await A.win.evaluate((k) => window.__velora.sessions.get(k).files.list('').then(() => null, (e) => e.message), key2);
  assert.match(String(err), /not permitted/i);

  // the owner of C sees the session indicator
  const ind = await findWindow(C.app, 'indicator.html');
  await ind.waitForSelector('.item');
  assert.match(await ind.textContent('.item'), /Test-A/);
  await A.win.evaluate((k) => window.__velora.sessions.close(k), key2);
  await C.win.waitForFunction(() => window.velora.invoke('host:list').then((l) => l.length === 0), null, { timeout: 10000 });
});

test('host ends the session: viewer is informed and does not reconnect', async () => {
  await B.win.evaluate(() => window.velora.invoke('host:end-all'));
  const st = await waitState(A, mainKey, 'ended', 10000);
  assert.match(st.detail, /ended/i);
  await sleep(2500);
  assert.equal((await sessionState(A, mainKey)).state, 'ended');
  assert.equal((await hostSessions(B)).length, 0);
  // indicator disappears when nothing is active
  await B.app.evaluate(async ({ BrowserWindow }) => {
    for (let i = 0; i < 30; i++) {
      if (!BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('indicator'))) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('indicator still visible');
  });
});

test('history and address book record the sessions', async () => {
  const book = await A.win.evaluate(() => window.velora.invoke('devices:list'));
  const b = book.devices.find((d) => d.id === B.info.id);
  assert.ok(b, 'B in address book');
  assert.ok(book.history.some((h) => h.peerId === B.info.id && h.dir === 'out'));
  const hb = await B.win.evaluate(() => window.velora.invoke('devices:list'));
  assert.ok(hb.history.some((h) => h.peerId === A.info.id && h.dir === 'in' && h.end));
});

test('refusing incoming connections is enforced', async () => {
  await C.win.evaluate(() => window.velora.invoke('settings:set', 'security.acceptIncoming', false));
  const key = await openSession(A, C);
  const st = await waitState(A, key, 'failed', 10000);
  assert.match(st.detail, /not accepting/i);
  await C.win.evaluate(() => window.velora.invoke('settings:set', 'security.acceptIncoming', true));
});
