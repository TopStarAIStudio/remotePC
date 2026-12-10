'use strict';
/** Address book (known devices) and connection history. */
const path = require('path');
const { app } = require('electron');
const { JsonStore } = require('./json-store');

const MAX_HISTORY = 500;

class DeviceBook {
  constructor() {
    this.store = new JsonStore(path.join(app.getPath('userData'), 'devices.json'), { devices: {}, history: [] });
  }

  list() {
    return Object.values(this.store.data.devices).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  get(id) { return this.store.data.devices[id] || null; }

  upsert(id, patch) {
    const cur = this.store.data.devices[id] || { id, alias: '', name: '', favorite: false, connections: 0, lastSeen: 0, createdAt: Date.now() };
    const next = { ...cur, ...patch, id };
    this.store.data.devices[id] = next;
    this.store.save();
    return next;
  }

  remove(id) {
    delete this.store.data.devices[id];
    this.store.save();
  }

  addHistory(entry) {
    const h = this.store.data.history;
    const rec = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...entry };
    h.unshift(rec);
    if (h.length > MAX_HISTORY) h.length = MAX_HISTORY;
    this.store.save();
    return rec.id;
  }

  updateHistory(id, patch) {
    const rec = this.store.data.history.find((r) => r.id === id);
    if (rec) { Object.assign(rec, patch); this.store.save(); }
  }

  history() { return this.store.data.history; }

  clearHistory() { this.store.data.history = []; this.store.save(); }

  /** Called when an outgoing session connects. */
  recordOutgoing(id, name) {
    const cur = this.get(id);
    this.upsert(id, { name: name || (cur && cur.name) || '', lastSeen: Date.now(), connections: ((cur && cur.connections) || 0) + 1 });
  }

  flush() { this.store.flush(); }
}

module.exports = { DeviceBook };
