/** Devices: address book (aliases, favorites, trust for unattended access) and history. */
import { icon, esc, formatId, normalizeId, timeAgo, formatDuration, toast, modal, cleanError } from '../lib/ui.js';

const api = window.velora;

export function mountDevices(app, root) {
  let tab = 'devices';
  let query = '';
  let favOnly = false;

  root.innerHTML = `
    <div class="view-head">
      <div><h1>Devices</h1><p>Your address book, trusted devices and complete connection history.</p></div>
      <div class="seg"><button data-tab="devices">${icon('users', 15)} Address book</button><button data-tab="history">${icon('history', 15)} History</button></div>
    </div>
    <div class="body"></div>`;
  const body = root.querySelector('.body');
  root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; render(); }; });

  function render() {
    root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'devices') renderDevices(); else renderHistory();
  }

  function renderDevices() {
    const trusted = new Set(app.book.trusted || []);
    const q = query.toLowerCase();
    const list = app.book.devices
      .filter((d) => !favOnly || d.favorite)
      .filter((d) => !q || `${d.alias} ${d.name} ${d.id}`.toLowerCase().includes(q.replace(/\s/g, '')) || `${d.alias} ${d.name}`.toLowerCase().includes(q))
      .sort((a, b) => (b.favorite - a.favorite) || (b.lastSeen - a.lastSeen));
    body.innerHTML = `
      <div class="toolbar-row">
        <input class="input" id="dev-q" placeholder="Search name or ID" value="${esc(query)}">
        <button class="btn ${favOnly ? 'active' : ''}" id="fav-only">${icon('star', 15)} Favorites</button>
        <div style="flex:1"></div>
        <button class="btn primary" id="add-dev">${icon('plus', 15)} Add device</button>
      </div>
      ${list.length ? `<table class="table"><thead><tr><th>Device</th><th>Status</th><th>Last session</th><th>Sessions</th><th title="May use your unattended password when 'trusted devices only' is enabled">Trusted</th><th></th></tr></thead><tbody>
      ${list.map((d) => {
        const online = app.presence[d.id];
        return `<tr data-id="${d.id}">
          <td><div class="who"><div class="avatar">${icon('monitor', 17)}<span class="dot ${online ? 'ok' : ''}"></span></div>
            <div><b>${esc(d.alias || d.name || 'Unnamed device')}</b><span>${formatId(d.id)}${d.alias && d.name ? ` · ${esc(d.name)}` : ''}</span></div></div></td>
          <td>${online ? '<span class="chip ok">Online</span>' : '<span class="chip">Offline</span>'}</td>
          <td class="muted">${timeAgo(d.lastSeen)}</td>
          <td class="muted">${d.connections || 0}</td>
          <td><button class="btn sm icon ${trusted.has(d.id) ? 'active' : ''}" data-a="trust" title="${trusted.has(d.id) ? 'Trusted for unattended access' : 'Not trusted'}">${icon(trusted.has(d.id) ? 'shield-check' : 'shield', 15)}</button></td>
          <td>
            <button class="btn sm icon ghost ${d.favorite ? 'fav-on' : 'fav-off'}" data-a="fav" title="${d.favorite ? 'Remove from favorites' : 'Add to favorites'}">${icon('star', 15)}</button>
            <button class="btn sm icon ghost" data-a="edit" title="Rename">${icon('pencil', 15)}</button>
            <button class="btn sm icon ghost" data-a="remove" title="Remove">${icon('trash-2', 15)}</button>
            <button class="btn sm primary" data-a="connect">${icon('zap', 14)} Connect</button>
          </td></tr>`;
      }).join('')}</tbody></table>`
        : `<div class="empty">${icon('users', 28)}<div>${app.book.devices.length ? 'No devices match.' : 'No devices yet. Connect to a desk or add one by ID.'}</div></div>`}`;

    const qi = body.querySelector('#dev-q');
    qi.oninput = () => { query = qi.value; renderDevices(); body.querySelector('#dev-q').focus(); const v = body.querySelector('#dev-q'); v.setSelectionRange(v.value.length, v.value.length); };
    body.querySelector('#fav-only').onclick = () => { favOnly = !favOnly; renderDevices(); };
    body.querySelector('#add-dev').onclick = addDevice;
    body.querySelectorAll('tr[data-id] [data-a]').forEach((b) => {
      b.onclick = () => rowAction(b.closest('tr').dataset.id, b.dataset.a);
    });
  }

  async function rowAction(id, a) {
    const d = app.book.devices.find((x) => x.id === id);
    try {
      if (a === 'connect') { app.sessions.open(id); app.navigate('sessions'); return; }
      if (a === 'fav') await api.invoke('devices:upsert', id, { favorite: !d.favorite });
      if (a === 'trust') {
        const isTrusted = (app.book.trusted || []).includes(id);
        await api.invoke('devices:trust', id, !isTrusted);
        toast(isTrusted ? 'Device is no longer trusted' : 'Device trusted for unattended access', 'ok');
      }
      if (a === 'edit') {
        await modal({
          title: 'Rename device',
          body: `<div class="field"><label>Display name</label><input class="input" id="m-alias" value="${esc(d.alias || d.name || '')}" maxlength="60"></div>`,
          onOk: (r) => api.invoke('devices:upsert', id, { alias: r.querySelector('#m-alias').value.trim() }),
        });
      }
      if (a === 'remove') {
        const ok = await modal({ title: 'Remove device?', body: `<p class="muted">${esc(d.alias || d.name || formatId(id))} will be removed from your address book. History is kept.</p>`, ok: 'Remove', danger: true });
        if (ok) { await api.invoke('devices:remove', id); if ((app.book.trusted || []).includes(id)) await api.invoke('devices:trust', id, false); }
      }
      await app.refreshBook();
    } catch (e) { toast(cleanError(e), 'error'); }
  }

  async function addDevice() {
    await modal({
      title: 'Add device',
      body: `<div class="field"><label>Velora ID</label><input class="input" id="m-id" placeholder="123 456 789"></div>
             <div class="field" style="margin-top:12px"><label>Name (optional)</label><input class="input" id="m-alias" maxlength="60"></div>`,
      ok: 'Add',
      onOk: async (r) => {
        const id = normalizeId(r.querySelector('#m-id').value);
        if (!id) throw new Error('Enter a valid 9-digit ID');
        await api.invoke('devices:upsert', id, { alias: r.querySelector('#m-alias').value.trim() });
      },
    });
    await app.refreshBook();
  }

  function renderHistory() {
    const h = app.book.history;
    body.innerHTML = `
      <div class="toolbar-row"><div class="muted">${h.length} session${h.length === 1 ? '' : 's'} recorded</div><div style="flex:1"></div>
        <button class="btn" id="clear-h" ${h.length ? '' : 'disabled'}>${icon('trash-2', 15)} Clear history</button></div>
      ${h.length ? `<table class="table"><thead><tr><th>Direction</th><th>Device</th><th>Started</th><th>Duration</th><th>Method</th><th>Result</th></tr></thead><tbody>
      ${h.map((r) => `<tr>
        <td>${r.dir === 'in' ? `<span class="dir-in">${icon('arrow-down-to-line', 15)} Incoming</span>` : `<span class="dir-out">${icon('arrow-up-from-line', 15)} Outgoing</span>`}</td>
        <td><div class="who"><div><b>${esc(r.peerName || 'Unknown')}</b><span>${formatId(r.peerId)}</span></div></div></td>
        <td class="muted">${new Date(r.start).toLocaleString()}</td>
        <td class="muted">${r.end ? formatDuration(r.end - r.start) : (r.result === 'active' ? 'in progress' : '—')}</td>
        <td class="muted">${esc(r.method || '—')}</td>
        <td><span class="chip ${r.result === 'active' ? 'ok' : ['rejected', 'timeout', 'network', 'failed'].includes(r.result) ? 'warn' : ''}">${esc(r.result || '—')}</span></td>
      </tr>`).join('')}</tbody></table>` : `<div class="empty">${icon('clock', 28)}<div>No sessions yet.</div></div>`}`;
    const c = body.querySelector('#clear-h');
    c.onclick = async () => {
      if (await modal({ title: 'Clear history?', body: '<p class="muted">All recorded sessions will be deleted.</p>', ok: 'Clear', danger: true })) {
        await api.invoke('devices:clear-history');
        await app.refreshBook();
      }
    };
  }

  app.on('book', render);
  render();
  return { onShow: () => app.refreshBook().catch(() => {}) };
}
