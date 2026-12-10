/** Settings: general, security & access, notifications, network, transfers, diagnostics. */
import { icon, esc, switchHtml, toast, modal, cleanError, formatId } from '../lib/ui.js';

const api = window.velora;

function row(key, title, desc, checked, disabled = false) {
  return `<div class="set-row"><div class="txt"><b>${title}</b>${desc ? `<span>${desc}</span>` : ''}</div>${switchHtml(key, checked, disabled)}</div>`;
}

function head(ic, title, sub) {
  return `<div class="card-head"><div class="ic">${icon(ic, 18)}</div><div><h3>${title}</h3><div class="muted" style="font-size:12.5px">${sub}</div></div></div>`;
}

export function mountSettings(app, root) {
  async function render() {
    const s = app.settings;
    const u = s.security.unattended;
    const n = s.notifications;
    const net = app.net || {};
    const dp = s.security.defaultPermissions;
    root.innerHTML = `
      <div class="view-head"><div><h1>Settings</h1><p>Control how this desk behaves, who can reach it and what they may do.</p></div></div>
      <div class="settings-grid">
        <div class="card glass">
          ${head('monitor', 'General', 'Identity and desktop behavior')}
          <div class="set-row"><div class="txt"><b>Device name</b><span>Shown to people who connect to you</span></div>
            <input class="input" style="max-width:220px" id="dev-name" value="${esc(s.deviceName)}" maxlength="64"></div>
          ${row('startup.launchAtLogin', 'Launch at sign-in', 'Start Velora when you sign in to Windows', s.startup.launchAtLogin)}
          ${row('startup.startMinimized', 'Start minimized to tray', 'When launched at sign-in, stay in the tray', s.startup.startMinimized)}
          ${row('window.minimizeToTray', 'Minimize to tray', 'Hide the window in the tray when minimized', s.window.minimizeToTray)}
          ${row('window.closeToTray', 'Close to tray', 'Keep running in the tray when the window is closed', s.window.closeToTray)}
        </div>

        <div class="card glass">
          ${head('shield-check', 'Security & access', 'Consent, unattended access and permissions')}
          ${row('security.acceptIncoming', 'Accept incoming connections', 'When off, all requests are refused automatically', s.security.acceptIncoming)}
          <div class="set-row"><div class="txt"><b>Unattended access password</b><span>${u.hasPassword ? 'A password is set. Devices that know it can connect without your approval.' : 'Not set. Every connection needs your approval.'}</span></div>
            <button class="btn sm" id="set-pw">${icon('key-round', 14)} ${u.hasPassword ? 'Change' : 'Set password'}</button>
            ${u.hasPassword ? `<button class="btn sm danger" id="clear-pw">${icon('trash-2', 14)}</button>` : ''}</div>
          ${row('security.unattended.enabled', 'Enable unattended access', 'Allow password logins (you are still notified and see an indicator)', u.enabled, !u.hasPassword)}
          ${row('security.unattended.trustedOnly', 'Trusted devices only', 'Only devices marked trusted in Devices may use the password', u.trustedOnly, !u.hasPassword)}
          <div class="set-row"><div class="txt"><b>Default permissions</b><span>Pre-selected in the approval prompt; used for unattended sessions</span></div>
            <div style="display:flex;gap:6px">
              <button class="btn sm icon ${dp.control ? 'active' : ''}" data-dp="control" title="Keyboard & mouse">${icon('mouse-pointer-2', 15)}</button>
              <button class="btn sm icon ${dp.clipboard ? 'active' : ''}" data-dp="clipboard" title="Clipboard">${icon('clipboard', 15)}</button>
              <button class="btn sm icon ${dp.files ? 'active' : ''}" data-dp="files" title="Files">${icon('folder', 15)}</button>
            </div></div>
          <div class="set-row"><div class="txt"><b>Approval timeout</b><span>Requests are declined automatically after this time</span></div>
            <select class="input" style="max-width:130px" id="consent-timeout">${[20, 30, 45, 60, 120].map((v) => `<option value="${v}" ${s.security.consentTimeoutSec === v ? 'selected' : ''}>${v} seconds</option>`).join('')}</select></div>
        </div>

        <div class="card glass">
          ${head('bell', 'Notifications', 'Desktop notifications for session events')}
          ${row('notifications.enabled', 'Desktop notifications', 'Master switch for all notifications', n.enabled)}
          ${row('notifications.incomingRequest', 'Incoming requests', 'Someone asks to connect, or enters a wrong password', n.incomingRequest, !n.enabled)}
          ${row('notifications.sessionStarted', 'Session started', 'A remote device connected to this computer', n.sessionStarted, !n.enabled)}
          ${row('notifications.sessionEnded', 'Session ended', 'A remote device disconnected', n.sessionEnded, !n.enabled)}
          ${row('notifications.fileReceived', 'Files received', 'A file was saved to this computer', n.fileReceived, !n.enabled)}
        </div>

        <div class="card glass">
          ${head('globe', 'Network', 'How devices find each other')}
          <div class="set-row"><div class="txt"><b>Connection mode</b><span>${s.network.mode === 'auto' ? 'Automatic: discovers Velora devices on your local network and relays signaling between them.' : 'Custom rendezvous server (for connections over the internet).'}</span></div>
            <select class="input" style="max-width:170px" id="net-mode"><option value="auto" ${s.network.mode === 'auto' ? 'selected' : ''}>Automatic (LAN)</option><option value="custom" ${s.network.mode === 'custom' ? 'selected' : ''}>Custom server</option></select></div>
          ${s.network.mode === 'custom' ? `
          <div class="set-row"><div class="txt"><b>Server address</b><span>ws://host:21118 or wss://…</span></div>
            <input class="input" style="max-width:260px" id="srv-url" value="${esc(s.network.serverUrl)}"><button class="btn sm" id="srv-apply">Apply</button></div>
          ${row('network.embeddedServer', 'Host a server on this computer', `Lets other devices use ws://${esc((net.lanAddresses || [])[0] || 'this-pc')}:${s.network.embeddedPort}`, s.network.embeddedServer)}` : ''}
          <div class="set-row"><div class="txt"><b>Status</b><span class="mono" style="font-size:12px">${esc(net.signaling || 'offline')} · ${esc(net.url || '—')}${net.role === 'server' ? ' · hosting' : ''}${net.lastError && net.signaling !== 'online' ? ` · ${esc(net.lastError)}` : ''}</span></div>
            <button class="btn sm" id="net-reapply">${icon('refresh-cw', 14)} Reconnect</button></div>
          ${(net.discovered || []).length ? `<div class="set-row"><div class="txt"><b>Discovered on LAN</b><span class="mono" style="font-size:12px">${net.discovered.map((d) => `${esc(d.host || d.ip)} (${esc(d.ip)}:${d.port})`).join('<br>')}</span></div></div>` : ''}
          <div class="set-row"><div class="txt"><b>STUN / TURN servers</b><span>Used for NAT traversal over the internet. One URL per line; TURN as turn:user:pass@host:port</span></div></div>
          <textarea class="input" id="ice" style="height:74px;padding:10px 14px;resize:vertical;font-family:var(--mono);font-size:12px">${esc(s.network.iceServers.map(iceToLine).join('\n'))}</textarea>
          <div style="display:flex;justify-content:flex-end;margin-top:8px"><button class="btn sm" id="ice-save">Save ICE servers</button></div>
        </div>

        <div class="card glass">
          ${head('folder-open', 'File transfer', 'Where received files are saved')}
          <div class="set-row"><div class="txt"><b>Receive folder</b><span class="mono" style="font-size:12px">${esc(s.transfers.receiveDir)}</span></div>
            <button class="btn sm" id="recv-open">${icon('external-link', 14)}</button><button class="btn sm" id="recv-dir">Change</button></div>
          ${row('session.clipboardSync', 'Clipboard sync by default', 'Sync text and images with sessions you open', s.session.clipboardSync)}
        </div>

        <div class="card glass">
          ${head('info', 'About', 'Version and diagnostics')}
          <div class="set-row"><div class="txt"><b>Velora Remote ${esc(app.info.version)}</b><span>${esc(app.info.platform)} · ID ${formatId(app.info.id)}</span></div>
            <button class="btn sm" id="diag">${icon('activity', 14)} Diagnostics</button></div>
          <div class="set-row"><div class="txt"><b>Quit Velora Remote</b><span>Ends all sessions and stops accepting connections</span></div>
            <button class="btn sm danger" id="quit">${icon('log-out', 14)} Quit</button></div>
          <div id="diag-box"></div>
        </div>
      </div>`;
    bind();
  }

  function iceToLine(s) {
    const url = Array.isArray(s.urls) ? s.urls[0] : s.urls;
    if (s.username) return url.replace(/^(turns?):/, `$1:${s.username}:${s.credential || ''}@`);
    return url;
  }
  function lineToIce(line) {
    const m = line.match(/^(turns?):([^:@]+):([^@]*)@(.+)$/);
    if (m) return { urls: `${m[1]}:${m[4]}`, username: m[2], credential: m[3] };
    return { urls: line };
  }

  const set = async (k, v) => {
    try { await app.setSetting(k, v); } catch (e) { toast(cleanError(e), 'error'); render(); }
  };

  function bind() {
    root.querySelectorAll('.switch input[data-k]').forEach((inp) => {
      inp.onchange = async () => {
        await set(inp.dataset.k, inp.checked);
        if (inp.dataset.k === 'network.embeddedServer') await api.invoke('net:apply');
        render();
      };
    });
    const nameInput = root.querySelector('#dev-name');
    nameInput.onchange = () => { const v = nameInput.value.trim(); if (v) set('deviceName', v).then(() => toast('Device name saved', 'ok')); };
    root.querySelectorAll('[data-dp]').forEach((b) => {
      b.onclick = async () => {
        const dp = { ...app.settings.security.defaultPermissions };
        dp[b.dataset.dp] = !dp[b.dataset.dp];
        await set('security.defaultPermissions', dp);
        render();
      };
    });
    root.querySelector('#consent-timeout').onchange = (e) => set('security.consentTimeoutSec', Number(e.target.value));
    root.querySelector('#set-pw').onclick = async () => {
      const ok = await modal({
        title: 'Unattended access password',
        body: `<p class="muted" style="margin-top:0">Anyone with this password can connect to this computer without approval. You will still be notified and the session indicator stays visible.</p>
          <div class="field"><label>New password (min. 6 characters)</label><input class="input" type="password" id="pw1"></div>
          <div class="field" style="margin-top:12px"><label>Confirm password</label><input class="input" type="password" id="pw2"></div>`,
        onOk: async (r) => {
          const a = r.querySelector('#pw1').value; const b = r.querySelector('#pw2').value;
          if (a !== b) throw new Error('Passwords do not match');
          app.settings = await api.invoke('settings:set-password', a);
          app.emit('settings', app.settings);
        },
      });
      if (ok) toast('Unattended access enabled', 'ok');
      render();
    };
    const clear = root.querySelector('#clear-pw');
    if (clear) {
      clear.onclick = async () => {
        if (!await modal({ title: 'Remove password?', body: '<p class="muted">Unattended access will be disabled.</p>', ok: 'Remove', danger: true })) return;
        app.settings = await api.invoke('settings:clear-password');
        app.emit('settings', app.settings);
        render();
      };
    }
    root.querySelector('#net-mode').onchange = async (e) => {
      await set('network.mode', e.target.value);
      app.net = await api.invoke('net:apply');
      render();
    };
    const apply = root.querySelector('#srv-apply');
    if (apply) {
      apply.onclick = async () => {
        const v = root.querySelector('#srv-url').value.trim();
        if (!/^wss?:\/\/.+/.test(v)) { toast('Use ws://host:port or wss://host', 'warn'); return; }
        await set('network.serverUrl', v);
        app.net = await api.invoke('net:apply');
        toast('Server updated', 'ok');
        render();
      };
    }
    root.querySelector('#net-reapply').onclick = async () => { app.net = await api.invoke('net:apply'); render(); };
    root.querySelector('#ice-save').onclick = async () => {
      const lines = root.querySelector('#ice').value.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.some((l) => !/^(stun|turns?):/.test(l))) { toast('Each line must start with stun:, turn: or turns:', 'warn'); return; }
      await set('network.iceServers', lines.map(lineToIce));
      toast('ICE servers saved (applies to new sessions)', 'ok');
    };
    root.querySelector('#recv-open').onclick = () => api.invoke('app:open-path', app.settings.transfers.receiveDir);
    root.querySelector('#recv-dir').onclick = async () => {
      const d = await api.invoke('dialog:choose-dir');
      if (d) { await set('transfers.receiveDir', d); render(); }
    };
    root.querySelector('#quit').onclick = async () => {
      if (await modal({ title: 'Quit Velora Remote?', body: '<p class="muted">All sessions will end and this computer will stop accepting connections.</p>', ok: 'Quit', danger: true })) api.invoke('app:quit');
    };
    root.querySelector('#diag').onclick = async () => {
      const d = await api.invoke('diag:info');
      root.querySelector('#diag-box').innerHTML = `<div class="log-box">${esc(JSON.stringify({ net: d.net, host: d.host, clipboard: d.clipboard, displays: d.displays }, null, 2))}\n\n${esc(d.logs.join('\n'))}</div>`;
    };
  }

  app.on('net', () => { if (app.view === 'settings' && !root.contains(document.activeElement)) render(); });
  app.on('settings', () => { if (app.view === 'settings' && !root.contains(document.activeElement)) render(); });
  render();
  return { onShow: render };
}
