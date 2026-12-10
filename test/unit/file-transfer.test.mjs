// Exercises the renderer's file-transfer protocol over an in-memory data channel pair.
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FileTransferPeer } from '../../src/renderer/shared/file-transfer.js';
import { sendJson, Reassembler } from '../../src/renderer/shared/messaging.js';

const require = createRequire(import.meta.url);
const { FileService } = require('../../src/main/services/file-service.js');

class FakeChannel extends EventTarget {
  constructor() { super(); this.readyState = 'open'; this.bufferedAmount = 0; this.peer = null; this.binaryType = 'arraybuffer'; }
  send(data) {
    const copy = typeof data === 'string' ? data : data.slice(0);
    setImmediate(() => this.peer.dispatchEvent(Object.assign(new Event('message'), { data: copy })));
  }
}
function pair() { const a = new FakeChannel(); const b = new FakeChannel(); a.peer = b; b.peer = a; return [a, b]; }
function fsApi(svc, defaultDir) {
  return {
    list: (d) => svc.list(d),
    openRead: (p) => svc.openRead(p),
    read: async (h, n) => new Uint8Array(await svc.read(h, n)),
    openWrite: (dir, name) => svc.openWrite(dir || defaultDir, name),
    write: (h, d) => svc.write(h, d),
    close: (h, commit) => svc.close(h, { commit }),
  };
}

test('upload and download round-trip with integrity', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'velora-ft-'));
  const hostDir = path.join(root, 'host'); const clientDir = path.join(root, 'client');
  fs.mkdirSync(hostDir); fs.mkdirSync(clientDir);
  const src = path.join(root, 'payload.bin');
  const data = crypto.randomBytes(1024 * 1024 + 777);
  fs.writeFileSync(src, data);
  const [c, h] = pair();
  const events = [];
  const client = new FileTransferPeer(c, { role: 'client', fs: fsApi(new FileService(), clientDir), onEvent: (e) => events.push(e) });
  new FileTransferPeer(h, { role: 'host', fs: fsApi(new FileService(), hostDir) });

  const done = (dir) => new Promise((resolve, reject) => {
    const t = setInterval(() => {
      const e = events.find((x) => x.dir === dir && ['completed', 'failed'].includes(x.state));
      if (e) { clearInterval(t); e.state === 'completed' ? resolve(e) : reject(new Error(e.error)); }
    }, 10);
  });
  await client.upload(src, '');
  const up = await done('up');
  assert.equal(up.path, path.join(hostDir, 'payload.bin'));
  assert.ok(fs.readFileSync(up.path).equals(data));

  const listing = await client.list(hostDir);
  assert.deepEqual(listing.entries.map((e) => e.name), ['payload.bin']);

  client.download(up.path, null);
  const down = await done('down');
  assert.ok(fs.readFileSync(down.path).equals(data));

  await assert.rejects(client.list(path.join(root, 'missing')), /ENOENT/);
});

test('large JSON messages are chunked and reassembled', () => {
  const sent = [];
  const dc = { readyState: 'open', send: (s) => sent.push(s) };
  const big = { t: 'clip', content: { kind: 'image', data: 'x'.repeat(200000) } };
  sendJson(dc, big);
  assert.ok(sent.length > 1);
  const r = new Reassembler();
  let out = null;
  for (const s of sent.reverse()) out = r.push(s) || out; // order independent
  assert.deepEqual(out, big);
});
