/**
 * File transfer protocol over the "files" data channel.
 *
 * Control messages are JSON strings; file data travels in binary frames
 * prefixed with a 4-byte transfer id. The viewer ("client" role) can browse
 * the host, upload into a host folder and download host files. The host role
 * serves those requests through permission-checked main-process file APIs.
 */
import { drain } from './messaging.js';

const CHUNK = 64 * 1024;

export class FileTransferPeer {
  /**
   * @param {RTCDataChannel} dc
   * @param {{role: 'client'|'host', fs: object, onEvent?: Function}} opts
   */
  constructor(dc, { role, fs, onEvent }) {
    this.dc = dc;
    this.role = role;
    this.fs = fs;
    this.onEvent = onEvent || (() => {});
    this.transfers = new Map();
    this.pending = new Map(); // rid -> resolver for ls
    this.seq = role === 'client' ? 1 : 0x40000000;
    dc.binaryType = 'arraybuffer';
    dc.addEventListener('message', (e) => this._onMessage(e.data));
    dc.addEventListener('close', () => this._abortAll('Connection closed'));
  }

  _send(obj) { if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(obj)); }

  _emit(t, extra = {}) {
    this.onEvent({
      tid: t.tid, dir: t.dir, name: t.name, size: t.size, done: t.done, state: t.state,
      path: t.path, error: t.error, startedAt: t.startedAt, ...extra,
    });
  }

  _newTransfer(fields) {
    const t = { tid: this.seq++, done: 0, size: 0, state: 'starting', startedAt: Date.now(), ...fields };
    this.transfers.set(t.tid, t);
    return t;
  }

  _finish(t, state, extra = {}) {
    Object.assign(t, { state }, extra);
    this.transfers.delete(t.tid);
    this._emit(t);
  }

  _abortAll(reason) {
    for (const t of [...this.transfers.values()]) {
      if (t.writeHandle != null) this.fs.close(t.writeHandle, false).catch(() => {});
      if (t.readHandle != null) this.fs.close(t.readHandle, false).catch(() => {});
      this._finish(t, 'failed', { error: reason });
    }
    for (const [, r] of this.pending) r.reject(new Error(reason));
    this.pending.clear();
  }

  // ------------------------------------------------------------ client API
  list(path) {
    const rid = this.seq++;
    return new Promise((resolve, reject) => {
      this.pending.set(rid, { resolve, reject });
      this._send({ op: 'ls', rid, path: path || '' });
      setTimeout(() => { if (this.pending.delete(rid)) reject(new Error('Timed out')); }, 15000);
    });
  }

  /** Upload a local file (absolute path) into a folder on the host ('' = host's default inbox). */
  async upload(localPath, remoteDir) {
    const meta = await this.fs.openRead(localPath);
    const t = this._newTransfer({ dir: 'up', name: meta.name, size: meta.size, readHandle: meta.handle, localPath });
    this._emit(t);
    this._send({ op: 'put', tid: t.tid, name: meta.name, size: meta.size, dir: remoteDir || '' });
    return t.tid;
  }

  download(remotePath, localDir) {
    const name = String(remotePath).split(/[\\/]/).pop();
    const t = this._newTransfer({ dir: 'down', name, localDir, remotePath });
    this._emit(t);
    this._send({ op: 'get', tid: t.tid, path: remotePath });
    return t.tid;
  }

  cancel(tid) {
    const t = this.transfers.get(tid);
    if (!t) return;
    t.cancelled = true;
    this._send({ op: 'cancel', tid });
    if (t.writeHandle != null) this.fs.close(t.writeHandle, false).catch(() => {});
    if (t.readHandle != null) this.fs.close(t.readHandle, false).catch(() => {});
    this._finish(t, 'cancelled');
  }

  // ------------------------------------------------------------ streaming
  async _stream(t) {
    t.state = 'transferring';
    this._emit(t);
    let lastEmit = 0;
    try {
      while (t.done < t.size) {
        if (t.cancelled || this.dc.readyState !== 'open') return;
        await drain(this.dc);
        const chunk = await this.fs.read(t.readHandle, CHUNK);
        if (!chunk || !chunk.byteLength) throw new Error('Unexpected end of file');
        const frame = new Uint8Array(4 + chunk.byteLength);
        new DataView(frame.buffer).setUint32(0, t.tid, true);
        frame.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), 4);
        this.dc.send(frame.buffer);
        t.done += chunk.byteLength;
        if (Date.now() - lastEmit > 150) { lastEmit = Date.now(); this._emit(t); }
      }
      await this.fs.close(t.readHandle, false);
      t.readHandle = null;
      this._send({ op: t.dir === 'up' ? 'put-end' : 'get-end', tid: t.tid });
      if (t.dir === 'host-send') this._finish(t, 'completed');
      else { t.state = 'finalizing'; this._emit(t); }
    } catch (e) {
      if (t.readHandle != null) this.fs.close(t.readHandle, false).catch(() => {});
      this._send({ op: 'err', tid: t.tid, error: e.message });
      this._finish(t, 'failed', { error: e.message });
    }
  }

  _onBinary(buf) {
    if (buf.byteLength < 4) return;
    const tid = new DataView(buf).getUint32(0, true);
    const t = this.transfers.get(tid);
    if (!t || t.writeHandle == null || t.cancelled) return;
    const data = new Uint8Array(buf, 4);
    t.done += data.byteLength;
    t.writeChain = (t.writeChain || Promise.resolve()).then(() => this.fs.write(t.writeHandle, data));
    t.writeChain.catch((e) => { t.writeError = e; });
    if (!t.lastEmit || Date.now() - t.lastEmit > 150) { t.lastEmit = Date.now(); this._emit(t); }
  }

  async _completeWrite(t) {
    try {
      await t.writeChain;
      if (t.writeError) throw t.writeError;
      if (t.done !== t.size) throw new Error(`Size mismatch (${t.done}/${t.size})`);
      const res = await this.fs.close(t.writeHandle, true);
      t.writeHandle = null;
      return res;
    } catch (e) {
      if (t.writeHandle != null) this.fs.close(t.writeHandle, false).catch(() => {});
      t.writeHandle = null;
      throw e;
    }
  }

  // ------------------------------------------------------------ dispatcher
  async _onMessage(data) {
    if (typeof data !== 'string') return this._onBinary(data);
    let m;
    try { m = JSON.parse(data); } catch { return undefined; }
    const t = this.transfers.get(m.tid);
    try {
      switch (m.op) {
        // ---- host role
        case 'ls': {
          if (this.role !== 'host') return undefined;
          try {
            const res = await this.fs.list(m.path);
            this._send({ op: 'ls-r', rid: m.rid, ...res });
          } catch (e) {
            this._send({ op: 'ls-r', rid: m.rid, error: e.message });
          }
          return undefined;
        }
        case 'put': {
          if (this.role !== 'host') return undefined;
          const tr = { tid: m.tid, dir: 'in', name: m.name, size: Number(m.size) || 0, done: 0, state: 'transferring', startedAt: Date.now() };
          this.transfers.set(m.tid, tr);
          try {
            const w = await this.fs.openWrite(m.dir, m.name);
            tr.writeHandle = w.handle;
            tr.path = w.path;
            this._send({ op: 'put-ok', tid: m.tid, path: w.path });
            this._emit(tr);
          } catch (e) {
            this.transfers.delete(m.tid);
            this._send({ op: 'err', tid: m.tid, error: e.message });
          }
          return undefined;
        }
        case 'put-end': {
          if (!t) return undefined;
          try {
            const res = await this._completeWrite(t);
            this._send({ op: 'put-done', tid: t.tid, path: res && res.path });
            this._finish(t, 'completed', { path: res && res.path });
          } catch (e) {
            this._send({ op: 'err', tid: t.tid, error: e.message });
            this._finish(t, 'failed', { error: e.message });
          }
          return undefined;
        }
        case 'get': {
          if (this.role !== 'host') return undefined;
          try {
            const r = await this.fs.openRead(m.path);
            const tr = { tid: m.tid, dir: 'host-send', name: r.name, size: r.size, done: 0, readHandle: r.handle, state: 'waiting', startedAt: Date.now() };
            this.transfers.set(m.tid, tr);
            this._send({ op: 'get-meta', tid: m.tid, name: r.name, size: r.size });
          } catch (e) {
            this._send({ op: 'err', tid: m.tid, error: e.message });
          }
          return undefined;
        }
        case 'get-go':
          if (t && t.dir === 'host-send') this._stream(t);
          return undefined;

        // ---- client role
        case 'ls-r': {
          const p = this.pending.get(m.rid);
          if (!p) return undefined;
          this.pending.delete(m.rid);
          if (m.error) p.reject(new Error(m.error)); else p.resolve(m);
          return undefined;
        }
        case 'put-ok':
          if (t) { t.path = m.path; this._stream(t); }
          return undefined;
        case 'put-done':
          if (t) this._finish(t, 'completed', { path: m.path });
          return undefined;
        case 'get-meta': {
          if (!t) return undefined;
          t.size = Number(m.size) || 0;
          t.name = m.name;
          const w = await this.fs.openWrite(t.localDir, m.name);
          t.writeHandle = w.handle;
          t.path = w.path;
          t.state = 'transferring';
          this._emit(t);
          this._send({ op: 'get-go', tid: t.tid });
          return undefined;
        }
        case 'get-end': {
          if (!t) return undefined;
          const res = await this._completeWrite(t);
          this._finish(t, 'completed', { path: res && res.path });
          return undefined;
        }

        // ---- both
        case 'cancel':
        case 'err': {
          if (!t) return undefined;
          if (t.writeHandle != null) this.fs.close(t.writeHandle, false).catch(() => {});
          if (t.readHandle != null) this.fs.close(t.readHandle, false).catch(() => {});
          t.writeHandle = null; t.readHandle = null; t.cancelled = true;
          this._finish(t, m.op === 'cancel' ? 'cancelled' : 'failed', { error: m.error });
          return undefined;
        }
        default:
          return undefined;
      }
    } catch (e) {
      if (t) {
        this._send({ op: 'err', tid: t.tid, error: e.message });
        this._finish(t, 'failed', { error: e.message });
      }
      return undefined;
    }
  }
}
