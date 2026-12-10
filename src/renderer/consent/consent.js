/** Owner consent prompt for an incoming connection request. */
import { icon } from '../shared/icons.js';

const api = window.velora;
const sid = new URLSearchParams(location.search).get('sid');
const root = document.getElementById('root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (id) => `${id.slice(0, 3)} ${id.slice(3, 6)} ${id.slice(6)}`;

function perm(k, ic, title, desc, on) {
  return `<div class="perm">${icon(ic, 18)}<div class="t"><b>${title}</b><span>${desc}</span></div>
    <label class="switch"><input type="checkbox" data-p="${k}" ${on ? 'checked' : ''}><span class="track"></span></label></div>`;
}

async function main() {
  const info = await api.invoke('consent:get', sid);
  if (!info) { window.close(); return; }
  root.innerHTML = `
    <div class="top"><span class="dot warn pulse"></span><span class="eyebrow">Incoming connection request</span></div>
    <h1>Allow this device to access your computer?</h1>
    <div class="who"><div class="av">${icon('monitor-smartphone', 24)}</div>
      <div><b>${esc(info.alias || info.peerName)}</b><span>${fmt(info.peerId)}${info.knownDevice ? ' · known device' : ' · new device'}</span></div></div>
    <div>
      ${perm('view', 'eye', 'See your screen', 'Always included while connected', true).replace('<input', '<input disabled')}
      ${perm('control', 'mouse-pointer-2', 'Control keyboard & mouse', 'Allows the remote user to operate this PC', info.defaults.control)}
      ${perm('clipboard', 'clipboard', 'Share clipboard', 'Copy & paste between both computers', info.defaults.clipboard)}
      ${perm('files', 'folder', 'Transfer files', 'Browse, send and receive files', info.defaults.files)}
    </div>
    <label class="remember"><input type="checkbox" id="remember" checked> Add to my address book</label>
    <div class="timer"><i id="bar"></i></div>
    <div class="actions">
      <button class="btn danger" id="reject">${icon('x', 16)} Decline</button>
      <button class="btn primary" id="accept">${icon('check', 16)} Accept</button>
    </div>`;
  const total = Math.max(1, info.deadline - Date.now());
  const bar = document.getElementById('bar');
  const tick = () => { bar.style.width = `${Math.max(0, ((info.deadline - Date.now()) / total) * 100)}%`; };
  tick();
  setInterval(tick, 1000);
  const perms = () => Object.fromEntries([...root.querySelectorAll('[data-p]')].map((i) => [i.dataset.p, i.checked]));
  document.getElementById('accept').onclick = () => api.invoke('consent:decide', sid, true, perms(), { remember: document.getElementById('remember').checked });
  document.getElementById('reject').onclick = () => api.invoke('consent:decide', sid, false);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.invoke('consent:decide', sid, false); });
  document.getElementById('accept').focus();
}
main();
