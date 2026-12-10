'use strict';
/**
 * File system access used by transfers. Handles are opaque integers so
 * renderers never get raw descriptors; writes are serialized per handle.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

class FileService {
  constructor() {
    this.handles = new Map();
    this.seq = 0;
  }

  async roots() {
    const out = [];
    const home = os.homedir();
    for (const [label, p] of [['Desktop', path.join(home, 'Desktop')], ['Documents', path.join(home, 'Documents')], ['Downloads', path.join(home, 'Downloads')], ['Home', home]]) {
      if (fs.existsSync(p)) out.push({ name: label, path: p, dir: true, special: true });
    }
    if (process.platform === 'win32') {
      for (let c = 67; c <= 90; c++) { // C..Z
        const d = `${String.fromCharCode(c)}:\\`;
        try { await fsp.access(d); out.push({ name: `Drive ${d.slice(0, 2)}`, path: d, dir: true, drive: true }); } catch { /* none */ }
      }
    } else out.push({ name: '/', path: '/', dir: true, drive: true });
    return out;
  }

  async list(dir) {
    if (!dir) return { path: '', parent: null, entries: await this.roots() };
    const abs = path.resolve(dir);
    const names = await fsp.readdir(abs, { withFileTypes: true });
    const entries = [];
    await Promise.all(names.map(async (d) => {
      const p = path.join(abs, d.name);
      try {
        const st = await fsp.stat(p);
        entries.push({ name: d.name, path: p, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs });
      } catch { /* inaccessible entry */ }
    }));
    entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const parent = path.dirname(abs);
    return { path: abs, parent: parent === abs ? '' : parent, entries };
  }

  async openRead(file) {
    const abs = path.resolve(file);
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw new Error('Not a file');
    const fh = await fsp.open(abs, 'r');
    const h = ++this.seq;
    this.handles.set(h, { fh, pos: 0, size: st.size, name: path.basename(abs), path: abs, mode: 'r' });
    return { handle: h, size: st.size, name: path.basename(abs) };
  }

  async read(h, length) {
    const e = this.handles.get(h);
    if (!e || e.mode !== 'r') throw new Error('Bad handle');
    const len = Math.min(Math.max(1, length | 0), 1024 * 1024);
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await e.fh.read(buf, 0, len, e.pos);
    e.pos += bytesRead;
    return buf.subarray(0, bytesRead);
  }

  static safeName(name) {
    const base = String(name || 'file').split(/[\\/]/).pop().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
    return base && base !== '.' && base !== '..' ? base.slice(0, 200) : 'file';
  }

  async openWrite(dir, name) {
    const targetDir = path.resolve(dir);
    await fsp.mkdir(targetDir, { recursive: true });
    const safe = FileService.safeName(name);
    const ext = path.extname(safe);
    const stem = safe.slice(0, safe.length - ext.length);
    let candidate = path.join(targetDir, safe);
    for (let i = 1; fs.existsSync(candidate) || fs.existsSync(`${candidate}.part`); i++) {
      candidate = path.join(targetDir, `${stem} (${i})${ext}`);
    }
    const tmp = `${candidate}.part`;
    const fh = await fsp.open(tmp, 'wx');
    const h = ++this.seq;
    this.handles.set(h, { fh, mode: 'w', final: candidate, tmp, chain: Promise.resolve(), written: 0 });
    return { handle: h, path: candidate };
  }

  write(h, data) {
    const e = this.handles.get(h);
    if (!e || e.mode !== 'w') return Promise.reject(new Error('Bad handle'));
    const buf = Buffer.from(data);
    e.chain = e.chain.then(() => e.fh.write(buf, 0, buf.length, e.written)).then(() => { e.written += buf.length; });
    return e.chain;
  }

  async close(h, { commit = true } = {}) {
    const e = this.handles.get(h);
    if (!e) return null;
    this.handles.delete(h);
    if (e.mode === 'w') {
      try { await e.chain; } catch { commit = false; }
      await e.fh.close();
      if (commit) { await fsp.rename(e.tmp, e.final); return { path: e.final, size: e.written }; }
      await fsp.rm(e.tmp, { force: true });
      return null;
    }
    await e.fh.close();
    return null;
  }

  async closeAll() {
    for (const h of [...this.handles.keys()]) await this.close(h, { commit: false }).catch(() => {});
  }
}

module.exports = { FileService };
