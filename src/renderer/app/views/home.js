/** Home: this device's ID, connect form, incoming sessions, recent devices. */
import { icon, esc, formatId, normalizeId, toast, timeAgo, switchHtml, cleanError, formatDuration } from '../lib/ui.js';

const api = window.velora;

export function mountHome(app, root) {
  root.innerHTML = `
    <div class="view-head">
      <div><h1>Good to see you</h1><p>Share your address to receive help, or connect to another desk.</p></div>
    </div>
    <div class="home-grid">
      <div class="hero glass" id="hero"></div>
      <div class="connect-card glass">
        <div>
          <div class="eyebrow">${icon('plug-zap', 14)} Remote desk</div>
          <h3 style="margin:10px 0 2px;font-family:var(--font-display);font-weight:600;font-size:20px">Connect to a computer</h3>
          <div class="muted" style="font-size:13px">Enter the 9-digit Velora ID shown on the other device.</div>
        </div>
        <input class="input id-input" id="peer-id" placeholder="000 000 000" maxlength="11" autocomplete="off" spellcheck="false">
        <div id="pw-wrap" class="field hidden">
          <label>Unattended access password</label>
          <input class="input" id="peer-pw" type="password" placeholder="Leave empty to ask for approval" autocomplete="off">
        </div>
        <div class="connect-row">
          <button class="btn primary lg" id="btn-connect" style="flex:1">${icon('zap', 18)} Connect</button>
          <button class="btn lg icon" id="btn-pw" title="Use unattended password">${icon('key-round', 18)}</button>
        </div>
        <div class="muted" style="font-size:12px;display:flex;gap:8px;align-items:center">${icon('lock', 13)} End-to-end encrypted (DTLS-SRTP). The remote owner always sees active sessions.</div>
      </div>
    </div>
    <div id="incoming-wrap"></div>
    <div class="section-title"><h2>Recent &amp; favorites</h2><button class="link-btn" id="all-devices">All devices ${icon('chevron-right', 14)}</button></div>
    <div id="recent"></div>`;

  const idInput = root.querySelector('#peer-id');
  const pwInput = root.querySelector('#peer-pw');
  const pwWrap = root.querySelector('#pw-wrap');

  idInput.addEventListener('input', () => {
    const pos = idInput.selectionStart;
    const before = idInput.value.length;
    const digits = idInput.value.replace(/\D/g, '').slice(0, 9);
    idInput.value = digits.replace(/(\d{3})(?=\d)/g, '$1 ');
    const delta = idInput.value.length - before;
    idInput.setSelectionRange(pos + delta, pos + delta);
  });
  root.querySelector('#btn-pw').onclick = () => {
    pwWrap.classList.toggle('hidden');
    root.querySelector('#btn-pw').classList.toggle('active', !pwWrap.classList.contains('hidden'));
    if (!pwWrap.classList.contains('hidden')) pwInput.focus();
  };
  const connect = () => {
    const id = normalizeId(idInput.value);
    if (!id) { toast('Enter a valid 9-digit ID', 'warn'); idInput.focus(); return; }
    try {
      app.sessions.open(id, { password: pwInput.value });
      pwInput.value = '';
      app.navigate('sessions');
    } catch (e) { toast(cleanError(e), 'warn'); }
  };
  root.querySelector('#btn-connect').onclick = connect;
  idInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  pwInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  root.querySelector('#all-devices').onclick = () => app.navigate('devices');

  function renderHero() {
    const s = app.settings;
    const u = s.security.unattended;
    const net = app.net || {};
    root.querySelector('#hero').innerHTML = `
      <div class="eyebrow">${icon('monitor', 14)} This desk · ${esc(s.deviceName)}</div>
      <div class="big-id grad-text" id="my-id">${formatId(app.info.id)}</div>
      <div class="row">
        <button class="btn sm" id="copy-id">${icon('copy', 14)} Copy ID</button>
        <span class="chip ${net.signaling === 'online' ? 'ok' : 'warn'}"><span class="dot ${net.signaling === 'online' ? 'ok' : 'warn'}"></span>${net.signaling === 'online' ? 'Reachable' : 'Not reachable yet'}</span>
        ${net.role === 'server' ? `<span class="chip accent" title="Other Velora devices on your network connect through this computer">${icon('radar', 13)} LAN relay host</span>` : ''}
      </div>
      <p class="muted" style="margin:14px 0 0;font-size:13px;max-width:420px">Share this ID with someone you trust. Every request needs your approval unless you enable unattended access, and you can end any session instantly.</p>
      <div class="hero-foot">
        <div class="set-row" style="border:none;padding:0;gap:10px">${switchHtml('security.acceptIncoming', s.security.acceptIncoming)}<div class="txt"><b>Accept connections</b></div></div>
        <div class="set-row" style="border:none;padding:0;gap:10px;margin-left:14px">${switchHtml('security.unattended.enabled', u.enabled, !u.hasPassword)}<div class="txt"><b>Unattended access</b>${u.hasPassword ? '' : '<span>Set a password in Settings</span>'}</div></div>
      </div>`;
    root.querySelector('#copy-id').onclick = () => { navigator.clipboard.writeText(app.info.id); toast('ID copied', 'ok'); };
    root.querySelectorAll('#hero [data-k]').forEach((inp) => {
      inp.onchange = () => app.setSetting(inp.dataset.k, inp.checked).catch((e) => { toast(cleanError(e), 'error'); renderHero(); });
    });
  }

  function renderIncoming() {
    const list = app.host.filter((s) => s.state === 'active' || s.state === 'pending');
    const wrap = root.querySelector('#incoming-wrap');
    if (!list.length) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = `
      <div class="section-title"><h2>${icon('shield-check', 14)} Incoming sessions on this computer</h2>
        <button class="btn sm danger" id="end-all">${icon('power', 14)} Disconnect all</button></div>
      <div class="incoming-list">${list.map((s) => `
        <div class="incoming-item" data-sid="${esc(s.sid)}">
          <div class="avatar">${icon('monitor-smartphone', 18)}<span class="dot ${s.state === 'active' ? 'danger pulse' : 'warn'}"></span></div>
          <div class="info"><b>${esc(s.peerName)}</b> <span class="muted mono">${formatId(s.peerId)}</span>
            <div class="muted" style="font-size:12px">${s.state === 'active' ? `Connected via ${esc(s.method)} · ${formatDuration(Date.now() - s.startedAt)}` : 'Waiting for your approval'}</div></div>
          ${s.state === 'active' ? `<div class="perms">
            <button class="btn sm icon ${s.permissions.control ? 'active' : ''}" data-perm="control" title="Keyboard & mouse">${icon('mouse-pointer-2', 15)}</button>
            <button class="btn sm icon ${s.permissions.clipboard ? 'active' : ''}" data-perm="clipboard" title="Clipboard">${icon('clipboard', 15)}</button>
            <button class="btn sm icon ${s.permissions.files ? 'active' : ''}" data-perm="files" title="File transfer">${icon('folder', 15)}</button>
          </div>` : ''}
          <button class="btn sm danger" data-end>${icon('x', 14)} ${s.state === 'active' ? 'Disconnect' : 'Reject'}</button>
        </div>`).join('')}</div>`;
    wrap.querySelector('#end-all').onclick = () => api.invoke('host:end-all');
    wrap.querySelectorAll('.incoming-item').forEach((row) => {
      const sid = row.dataset.sid;
      const s = list.find((x) => x.sid === sid);
      row.querySelector('[data-end]').onclick = () => (s.state === 'active' ? api.invoke('host:end', sid) : api.invoke('consent:decide', sid, false));
      row.querySelectorAll('[data-perm]').forEach((b) => {
        b.onclick = () => api.invoke('host:set-permissions', sid, { [b.dataset.perm]: !s.permissions[b.dataset.perm] });
      });
    });
  }

  function renderRecent() {
    const devs = [...app.book.devices].sort((a, b) => (b.favorite - a.favorite) || (b.lastSeen - a.lastSeen)).slice(0, 8);
    const wrap = root.querySelector('#recent');
    if (!devs.length) {
      wrap.innerHTML = `<div class="empty">${icon('sparkles', 28)}<div>Devices you connect to will appear here.</div></div>`;
      return;
    }
    wrap.innerHTML = `<div class="device-cards">${devs.map((d) => {
      const online = app.presence[d.id];
      return `<div class="device-card glass" data-id="${d.id}">
        <div class="top">
          <div class="avatar">${icon('monitor', 18)}<span class="dot ${online ? 'ok' : ''}"></span></div>
          <div style="min-width:0;flex:1"><div class="name">${esc(d.alias || d.name || 'Unnamed device')}</div><div class="id">${formatId(d.id)}</div></div>
          ${d.favorite ? `<span class="fav-on">${icon('star', 15)}</span>` : ''}
        </div>
        <div class="muted" style="font-size:12px">${online ? 'Online' : 'Offline'} · last session ${timeAgo(d.lastSeen)}</div>
        <div class="actions"><button class="btn sm primary" data-connect>${icon('zap', 14)} Connect</button></div>
      </div>`;
    }).join('')}</div>`;
    wrap.querySelectorAll('[data-connect]').forEach((b) => {
      b.onclick = () => {
        const id = b.closest('[data-id]').dataset.id;
        try { app.sessions.open(id); app.navigate('sessions'); } catch (e) { toast(cleanError(e), 'warn'); }
      };
    });
  }

  renderHero(); renderIncoming(); renderRecent();
  app.on('settings', renderHero);
  app.on('net', renderHero);
  app.on('host', renderIncoming);
  app.on('book', renderRecent);
  setInterval(() => { if (app.view === 'home' && app.host.length) renderIncoming(); }, 5000);

  return { onShow() { renderIncoming(); idInput.focus(); } };
}
