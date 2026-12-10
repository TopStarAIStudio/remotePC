'use strict';
/**
 * Device identity: a persistent Ed25519 key pair. The private key is
 * encrypted at rest with the OS keystore (DPAPI on Windows) when available.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');
const { deriveId } = require('../../shared/id');

let cached;

function loadIdentity() {
  if (cached) return cached;
  const file = path.join(app.getPath('userData'), 'identity.json');
  let privateKey;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    let pem = raw.pem;
    if (raw.enc) pem = safeStorage.decryptString(Buffer.from(raw.enc, 'base64'));
    privateKey = crypto.createPrivateKey(pem);
  } catch {
    const pair = crypto.generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    const record = safeStorage.isEncryptionAvailable()
      ? { enc: safeStorage.encryptString(pem).toString('base64') }
      : { pem };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record));
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  cached = {
    id: deriveId(pubDer),
    publicKeyB64: pubDer.toString('base64'),
    sign: (buf) => crypto.sign(null, buf, privateKey),
  };
  return cached;
}

module.exports = { loadIdentity };
