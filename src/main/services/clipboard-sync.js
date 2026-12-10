'use strict';
/**
 * Watches the local clipboard and applies clipboard content received from
 * peers (text and PNG images). Uses Electron's asynchronous W3C-style
 * clipboard API. Remote-applied values are remembered so they are not
 * echoed back to the peer.
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { clipboard, ClipboardItem } = require('electron');

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
const POLL_MS = 700;

function hash(kind, data) { return crypto.createHash('sha1').update(kind).update(data).digest('hex'); }

class ClipboardSync extends EventEmitter {
  constructor() {
    super();
    this.timer = null;
    this.last = null;
    this.busy = false;
    this.stats = { sent: 0, received: 0 };
  }

  /** Reads the clipboard as {kind, data} (image as base64 PNG) or null. */
  async read() {
    const items = await clipboard.read();
    for (const it of items) {
      if (it.types.includes('image/png')) {
        const blob = await it.getType('image/png');
        if (blob.size <= MAX_IMAGE_BYTES) return { kind: 'image', data: Buffer.from(await blob.arrayBuffer()).toString('base64') };
      }
    }
    for (const it of items) {
      if (it.types.includes('text/plain')) {
        const v = await it.getType('text/plain');
        const text = typeof v === 'string' ? v : await v.text();
        if (text && text.length <= MAX_TEXT) return { kind: 'text', data: text };
      }
    }
    return null;
  }

  async snapshotHash() {
    try {
      const c = await this.read();
      return c ? hash(c.kind, c.data) : null;
    } catch { return null; }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), POLL_MS);
    this.snapshotHash().then((h) => { this.last = h; });
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const c = await this.read();
      if (!c) return;
      const h = hash(c.kind, c.data);
      if (h === this.last) return;
      this.last = h;
      this.stats.sent += 1;
      this.emit('change', c);
    } catch { /* clipboard temporarily locked by another app */ } finally {
      this.busy = false;
    }
  }

  async apply(content) {
    if (!content || typeof content.data !== 'string') return;
    if (content.kind === 'text') {
      const text = content.data.slice(0, MAX_TEXT);
      this.last = hash('text', text);
      await clipboard.writeText(text);
    } else if (content.kind === 'image') {
      const png = Buffer.from(content.data, 'base64');
      if (png.length > MAX_IMAGE_BYTES || png.readUInt32BE(0) !== 0x89504e47) return;
      this.last = hash('image', content.data);
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    } else return;
    this.stats.received += 1;
  }
}

module.exports = { ClipboardSync };
