/** Tiny DOM/UI helpers: escaping, formatting, toasts, modals, switches. */
import { icon } from '../../shared/icons.js';

export { icon };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function formatId(id) {
  const d = String(id || '').replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
}

export function normalizeId(input) {
  const d = String(input || '').replace(/\D/g, '');
  return /^[1-9]\d{8}$/.test(d) ? d : null;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function formatDuration(ms) {
  if (ms == null || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${r}s`;
  return `${r}s`;
}

export function timeAgo(ts) {
  if (!ts) return 'never';
  const d = Date.now() - ts;
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.floor(d / 60000)} min ago`;
  if (d < 86400000) return `${Math.floor(d / 3600000)} h ago`;
  if (d < 7 * 86400000) return `${Math.floor(d / 86400000)} d ago`;
  return new Date(ts).toLocaleDateString();
}

export function toast(text, level = 'info', ms = 3800) {
  const ic = { ok: 'circle-check', error: 'circle-x', warn: 'circle-alert', info: 'info' }[level] || 'info';
  const t = el(`<div class="toast ${level}">${icon(ic, 18)}<span>${esc(text)}</span></div>`);
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
}

export function switchHtml(name, checked, disabled = false) {
  return `<label class="switch"><input type="checkbox" data-k="${esc(name)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span class="track"></span></label>`;
}

/**
 * Promise-based modal. `body` is HTML; `onOk(root)` may throw/return false to keep it open.
 */
export function modal({ title, body, ok = 'Save', cancel = 'Cancel', danger = false, onOk }) {
  return new Promise((resolve) => {
    const root = el(`
      <div class="modal-back">
        <div class="modal glass">
          <h3>${esc(title)}</h3>
          <div class="mbody">${body}</div>
          <div class="err"></div>
          <div class="actions">
            <button class="btn" data-a="cancel">${esc(cancel)}</button>
            <button class="btn ${danger ? 'danger' : 'primary'}" data-a="ok">${esc(ok)}</button>
          </div>
        </div>
      </div>`);
    document.getElementById('modal-root').appendChild(root);
    const first = root.querySelector('input, select, textarea');
    if (first) setTimeout(() => first.focus(), 30);
    const close = (v) => { root.remove(); resolve(v); };
    const submit = async () => {
      try {
        const r = onOk ? await onOk(root) : true;
        if (r === false) return;
        close(r === undefined ? true : r);
      } catch (e) {
        root.querySelector('.err').textContent = e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      }
    };
    root.addEventListener('click', (e) => {
      if (e.target === root) close(null);
      const a = e.target.closest('[data-a]');
      if (a) (a.dataset.a === 'ok' ? submit() : close(null));
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') submit();
      if (e.key === 'Escape') close(null);
    });
  });
}

export function cleanError(e) {
  return String(e && e.message ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
