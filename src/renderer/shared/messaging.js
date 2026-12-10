/**
 * JSON messaging over RTCDataChannel with transparent chunking for payloads
 * larger than one SCTP message (e.g. clipboard images).
 */
const MAX_PART = 48 * 1024;
let seq = 0;

export function sendJson(dc, obj) {
  if (!dc || dc.readyState !== 'open') return false;
  const s = JSON.stringify(obj);
  if (s.length <= MAX_PART) {
    dc.send(s);
    return true;
  }
  const id = `${Date.now().toString(36)}${(seq++).toString(36)}`;
  const n = Math.ceil(s.length / MAX_PART);
  for (let i = 0; i < n; i++) dc.send(JSON.stringify({ t: '_part', id, i, n, d: s.slice(i * MAX_PART, (i + 1) * MAX_PART) }));
  return true;
}

export class Reassembler {
  constructor(maxBytes = 16 * 1024 * 1024) {
    this.parts = new Map();
    this.maxBytes = maxBytes;
  }

  /** Returns a complete message object, or null while parts are pending. */
  push(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return null; }
    if (!m || m.t !== '_part') return m;
    let e = this.parts.get(m.id);
    if (!e) {
      if (m.n * MAX_PART > this.maxBytes) return null;
      e = { n: m.n, got: 0, arr: new Array(m.n) };
      this.parts.set(m.id, e);
    }
    if (e.arr[m.i] == null) { e.arr[m.i] = m.d; e.got += 1; }
    if (e.got < e.n) return null;
    this.parts.delete(m.id);
    try { return JSON.parse(e.arr.join('')); } catch { return null; }
  }
}

/** Resolves when the channel's send buffer drains below `low` bytes. */
export function drain(dc, high = 4 * 1024 * 1024, low = 1024 * 1024) {
  if (dc.bufferedAmount < high) return Promise.resolve();
  dc.bufferedAmountLowThreshold = low;
  return new Promise((resolve, reject) => {
    const done = () => { dc.removeEventListener('bufferedamountlow', done); dc.removeEventListener('close', fail); resolve(); };
    const fail = () => { dc.removeEventListener('bufferedamountlow', done); reject(new Error('Channel closed')); };
    dc.addEventListener('bufferedamountlow', done);
    dc.addEventListener('close', fail, { once: true });
  });
}
