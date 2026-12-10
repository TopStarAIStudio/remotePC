'use strict';
/**
 * Authentication primitives for unattended access.
 *
 * The host stores scrypt(password, salt). A connecting client receives
 * {salt, nonce}, derives the same key from the typed password and returns
 * HMAC(key, nonce|sid|clientId|hostId). The password never crosses the wire,
 * proofs are bound to one session and one pair of devices, and failed
 * attempts are rate-limited per remote device.
 */
const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1 };

function deriveKey(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 32, SCRYPT);
}

function createPasswordRecord(password) {
  if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, key: deriveKey(password, salt).toString('hex') };
}

function proofMessage({ nonce, sid, clientId, hostId }) {
  return `velora-auth-v1|${nonce}|${sid}|${clientId}|${hostId}`;
}

function computeProof(password, salt, ctx) {
  const key = deriveKey(password, salt);
  return crypto.createHmac('sha256', key).update(proofMessage(ctx)).digest('hex');
}

function verifyProof(keyHex, proofHex, ctx) {
  if (typeof proofHex !== 'string' || !/^[0-9a-f]{64}$/.test(proofHex)) return false;
  const expected = crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(proofMessage(ctx)).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(proofHex, 'hex'));
}

/** Tracks failed attempts; locks a remote device out after repeated failures. */
class AttemptLimiter {
  constructor({ max = 5, windowMs = 5 * 60 * 1000, lockMs = 5 * 60 * 1000 } = {}) {
    Object.assign(this, { max, windowMs, lockMs });
    this.map = new Map();
  }
  isLocked(key, now = Date.now()) {
    const e = this.map.get(key);
    return !!(e && e.lockedUntil > now);
  }
  fail(key, now = Date.now()) {
    let e = this.map.get(key);
    if (!e || now - e.first > this.windowMs) e = { first: now, count: 0, lockedUntil: 0 };
    e.count += 1;
    if (e.count >= this.max) e.lockedUntil = now + this.lockMs;
    this.map.set(key, e);
    return e.lockedUntil > now;
  }
  success(key) { this.map.delete(key); }
}

/** Short-lived tokens that let a dropped session resume without re-consent. */
class ResumeTokens {
  constructor(ttlMs = 3 * 60 * 1000) { this.ttlMs = ttlMs; this.map = new Map(); }
  issue(peerId, data) {
    const token = crypto.randomBytes(24).toString('hex');
    this.map.set(token, { peerId, data, expires: Date.now() + this.ttlMs, active: true });
    return token;
  }
  /** Extend validity while a session is alive; starts the TTL clock again on drop. */
  touch(token) {
    const e = this.map.get(token);
    if (e) e.expires = Date.now() + this.ttlMs;
  }
  consume(token, peerId) {
    const e = this.map.get(token);
    if (!e || e.peerId !== peerId || e.expires < Date.now()) return null;
    e.expires = Date.now() + this.ttlMs;
    return e.data;
  }
  revoke(token) { this.map.delete(token); }
  revokePeer(peerId) {
    for (const [t, e] of this.map) if (e.peerId === peerId) this.map.delete(t);
  }
}

module.exports = { createPasswordRecord, computeProof, verifyProof, deriveKey, AttemptLimiter, ResumeTokens };
