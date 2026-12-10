'use strict';
/**
 * Device identity helpers shared by the desktop app and the rendezvous server.
 *
 * A device ID is a 9-digit number derived from the SHA-256 of the device's
 * Ed25519 public key (SPKI DER). The server verifies a signature over a random
 * challenge before binding an ID to a connection, so IDs cannot be hijacked.
 */
const crypto = require('crypto');

const ID_MIN = 100000000n;
const ID_SPAN = 900000000n;

function deriveId(publicKeyDer) {
  const digest = crypto.createHash('sha256').update(publicKeyDer).digest();
  const n = digest.readBigUInt64BE(0);
  return String((n % ID_SPAN) + ID_MIN);
}

function normalizeId(input) {
  const digits = String(input || '').replace(/\D/g, '');
  return /^[1-9]\d{8}$/.test(digits) ? digits : null;
}

function formatId(id) {
  const d = String(id || '');
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
}

module.exports = { deriveId, normalizeId, formatId };
