'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { deriveId, normalizeId, formatId } = require('../../src/shared/id');
const { createPasswordRecord, computeProof, verifyProof, AttemptLimiter, ResumeTokens } = require('../../src/main/services/auth');
const { VK, codeToVk } = require('../../src/main/input/keymap');
const { FileService } = require('../../src/main/services/file-service');
const { JsonStore } = require('../../src/main/services/json-store');

test('device IDs are 9 digits and derived deterministically from the key', () => {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const id = deriveId(der);
  assert.match(id, /^[1-9]\d{8}$/);
  assert.equal(deriveId(der), id);
  assert.equal(normalizeId('123 456 789'), '123456789');
  assert.equal(normalizeId('012345678'), null);
  assert.equal(normalizeId('12345'), null);
  assert.equal(formatId('123456789'), '123 456 789');
});

test('password proofs: correct password verifies, everything else fails', () => {
  const rec = createPasswordRecord('s3cret-pass');
  const ctx = { nonce: 'n1', sid: 's1', clientId: '111111111', hostId: '222222222' };
  const proof = computeProof('s3cret-pass', rec.salt, ctx);
  assert.ok(verifyProof(rec.key, proof, ctx));
  assert.ok(!verifyProof(rec.key, computeProof('wrong', rec.salt, ctx), ctx));
  // proofs are bound to the session and both device IDs (no replay)
  assert.ok(!verifyProof(rec.key, proof, { ...ctx, sid: 's2' }));
  assert.ok(!verifyProof(rec.key, proof, { ...ctx, nonce: 'n2' }));
  assert.ok(!verifyProof(rec.key, proof, { ...ctx, clientId: '333333333' }));
  assert.ok(!verifyProof(rec.key, 'zz', ctx));
  assert.throws(() => createPasswordRecord('123'), /at least 6/);
});

test('attempt limiter locks a device after repeated failures', () => {
  const l = new AttemptLimiter({ max: 3, windowMs: 1000, lockMs: 5000 });
  const t0 = 1_000_000;
  assert.equal(l.fail('x', t0), false);
  assert.equal(l.fail('x', t0 + 1), false);
  assert.equal(l.fail('x', t0 + 2), true);
  assert.ok(l.isLocked('x', t0 + 10));
  assert.ok(!l.isLocked('x', t0 + 6000));
  assert.ok(!l.isLocked('y', t0));
});

test('resume tokens are bound to the device and expire', () => {
  const r = new ResumeTokens(50);
  const tok = r.issue('111111111', { permissions: { control: true } });
  assert.equal(r.consume(tok, '222222222'), null, 'other device cannot use it');
  assert.deepEqual(r.consume(tok, '111111111'), { permissions: { control: true } });
  r.revoke(tok);
  assert.equal(r.consume(tok, '111111111'), null);
  const t2 = r.issue('111111111', {});
  r.map.get(t2).expires = Date.now() - 1;
  assert.equal(r.consume(t2, '111111111'), null);
});

test('keymap covers the full keyboard', () => {
  for (const code of ['KeyA', 'KeyZ', 'Digit0', 'F1', 'F12', 'Enter', 'Escape', 'ArrowUp', 'ShiftLeft', 'MetaLeft', 'Numpad5', 'Backquote', 'Space']) {
    assert.ok(codeToVk(code) != null, code);
  }
  assert.equal(VK.KeyA, 0x41);
  assert.equal(codeToVk('NotAKey'), null);
  assert.equal(codeToVk('__proto__'), null);
});

test('file service sanitizes names, avoids overwrites, writes atomically', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velora-fs-'));
  const fsvc = new FileService();
  assert.equal(FileService.safeName('..\\..\\evil.txt'), 'evil.txt');
  assert.equal(FileService.safeName('a:b*c?.txt'), 'a_b_c_.txt');
  assert.equal(FileService.safeName('..'), 'file');
  const w1 = await fsvc.openWrite(dir, '../escape.txt');
  assert.equal(path.dirname(w1.path), dir);
  await fsvc.write(w1.handle, Buffer.from('hello'));
  await fsvc.close(w1.handle, { commit: true });
  assert.equal(fs.readFileSync(path.join(dir, 'escape.txt'), 'utf8'), 'hello');
  const w2 = await fsvc.openWrite(dir, 'escape.txt');
  assert.equal(path.basename(w2.path), 'escape (1).txt');
  await fsvc.close(w2.handle, { commit: false });
  assert.ok(!fs.existsSync(w2.path) && !fs.existsSync(`${w2.path}.part`), 'aborted write leaves nothing behind');
  const listing = await fsvc.list(dir);
  assert.deepEqual(listing.entries.map((e) => e.name), ['escape.txt']);
});

test('json store persists and merges defaults', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'velora-store-')), 's.json');
  const s1 = new JsonStore(file, { a: { b: 1, c: 2 }, list: [] });
  s1.set('a.b', 5);
  s1.flush();
  const s2 = new JsonStore(file, { a: { b: 1, c: 2, d: 3 }, list: [] });
  assert.equal(s2.get('a.b'), 5);
  assert.equal(s2.get('a.d'), 3);
});
