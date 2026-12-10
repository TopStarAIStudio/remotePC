/**
 * Always-on-top indicator shown on the host while any remote session is
 * active. It cannot be closed - only the sessions themselves can be ended.
 */
import { icon } from '../shared/icons.js';

const api = window.velora;
const list = document.getElementById('list');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let sessions = [];

function dur(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function render() {
  list.innerHTML = sessions.map((s) => `
    <div class="item" data-sid="${esc(s.sid)}">
      <span class="dot danger pulse"></span>
      <div class="txt"><b>${esc(s.peerName)} is ${s.permissions.control ? 'controlling' : 'viewing'} this computer</b>
        <span>${esc(s.peerId.replace(/(\d{3})(?=\d)/g, '$1 '))} · <span data-dur>${dur(Date.now() - s.startedAt)}</span></span></div>
      <button class="mini ${s.permissions.control ? '' : 'off'}" data-p="control" title="Keyboard & mouse">${icon('mouse-pointer-2', 15)}</button>
      <button class="mini ${s.permissions.clipboard ? '' : 'off'}" data-p="clipboard" title="Clipboard">${icon('clipboard', 15)}</button>
      <button class="mini ${s.permissions.files ? '' : 'off'}" data-p="files" title="File transfer">${icon('folder', 15)}</button>
      <button class="mini" data-open title="Open Velora">${icon('app-window', 15)}</button>
      <button class="end" data-end>${icon('power', 13)} Disconnect</button>
    </div>`).join('');
}

list.addEventListener('click', (e) => {
  const item = e.target.closest('.item');
  if (!item) return;
  const s = sessions.find((x) => x.sid === item.dataset.sid);
  if (!s) return;
  const p = e.target.closest('[data-p]');
  if (p) api.invoke('host:set-permissions', s.sid, { [p.dataset.p]: !s.permissions[p.dataset.p] });
  if (e.target.closest('[data-end]')) api.invoke('host:end', s.sid);
  if (e.target.closest('[data-open]')) api.invoke('indicator:open-main');
});

api.on('indicator:sessions', (l) => { sessions = l; render(); });
api.invoke('indicator:get').then((l) => { sessions = l; render(); });
setInterval(() => {
  document.querySelectorAll('[data-dur]').forEach((n, i) => { if (sessions[i]) n.textContent = dur(Date.now() - sessions[i].startedAt); });
}, 1000);
