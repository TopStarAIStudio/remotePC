'use strict';
/** Small JSON-file store with atomic writes and debounced persistence. */
const fs = require('fs');
const path = require('path');

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = mergeDeep(structuredClone(defaults), readJson(file) || {});
    this._timer = null;
  }

  get(key) {
    return key ? getPath(this.data, key) : this.data;
  }

  set(key, value) {
    setPath(this.data, key, value);
    this.save();
    return value;
  }

  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this._timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isPlain(o) { return o && typeof o === 'object' && !Array.isArray(o); }

function mergeDeep(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (isPlain(v) && isPlain(target[k])) mergeDeep(target[k], v);
    else target[k] = v;
  }
  return target;
}

function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (const p of parts.slice(0, -1)) {
    if (!isPlain(o[p])) o[p] = {};
    o = o[p];
  }
  o[parts[parts.length - 1]] = value;
}

module.exports = { JsonStore, mergeDeep };
