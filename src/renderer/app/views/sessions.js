/** Sessions: tab strip + single-session panes, or a live grid of all sessions. */
import { icon, esc, formatId } from '../lib/ui.js';
import { createSessionPane } from './session-view.js';

export function mountSessions(app, root) {
  root.innerHTML = `
    <div class="sessions-shell">
      <div class="tabbar">
        <div class="tabs"></div>
        <div class="seg">
          <button data-mode="tabs">${icon('app-window', 15)} Tabs</button>
          <button data-mode="grid">${icon('layout-grid', 15)} Grid</button>
        </div>
        <button class="btn sm" data-new>${icon('plus', 15)} New</button>
      </div>
      <div class="session-area">
        <div class="session-empty"><div class="inner">
          <div class="state-ico" style="margin:auto;width:64px;height:64px;border-radius:20px;display:grid;place-items:center;background:var(--grad-soft);border:1px solid rgba(139,92,246,.35);color:#d8ccff">${icon('monitor-up', 30)}</div>
          <h2>No active sessions</h2>
          <p class="muted">Connect to a remote desk to see it here. Open several at once and switch with tabs, or watch them all in the grid.</p>
          <button class="btn primary" data-new style="margin-top:10px">${icon('zap', 16)} New connection</button>
        </div></div>
        <div class="grid-view"></div>
      </div>
    </div>`;

  const tabs = root.querySelector('.tabs');
  const area = root.querySelector('.session-area');
  const grid = root.querySelector('.grid-view');
  const empty = root.querySelector('.session-empty');
  const panes = new Map();
  let mode = app.settings.session.viewMode === 'grid' ? 'grid' : 'tabs';

  root.querySelectorAll('[data-new]').forEach((b) => { b.onclick = () => app.navigate('home'); });
  root.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });

  function setMode(m) {
    mode = m;
    window.velora.invoke('settings:set', 'session.viewMode', m).catch(() => {});
    render();
  }

  function render() {
    const list = app.sessions.list();
    const activeKey = app.sessions.activeKey;
    empty.classList.toggle('hidden', list.length > 0);
    root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    tabs.innerHTML = list.map((s) => {
      const cls = s.state === 'connected' ? 'ok' : ['failed', 'ended'].includes(s.state) ? 'danger' : 'warn pulse';
      return `<div class="tab ${s.key === activeKey && mode === 'tabs' ? 'active' : ''}" data-key="${s.key}" title="${esc(s.name)} · ${formatId(s.peerId)}">
        <span class="dot ${cls}"></span><span class="t-name">${esc(s.hostName || formatId(s.peerId))}</span>
        ${s.hostName ? `<span class="t-id">${formatId(s.peerId)}</span>` : ''}
        <button class="close" data-close title="Disconnect">${icon('x', 13)}</button></div>`;
    }).join('');
    grid.classList.toggle('active', mode === 'grid' && list.length > 0);
    for (const [key, p] of panes) p.pane.classList.toggle('active', mode === 'tabs' && key === activeKey);
    if (mode === 'tabs' && panes.get(activeKey)) panes.get(activeKey).focus();
  }

  tabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    if (e.target.closest('[data-close]')) { app.sessions.close(tab.dataset.key); return; }
    if (mode !== 'tabs') mode = 'tabs';
    app.sessions.activate(tab.dataset.key);
  });
  tabs.addEventListener('auxclick', (e) => {
    const tab = e.target.closest('.tab');
    if (tab && e.button === 1) app.sessions.close(tab.dataset.key);
  });

  app.sessions.addEventListener('added', (e) => {
    const s = e.detail;
    const p = createSessionPane(app, s);
    panes.set(s.key, p);
    area.appendChild(p.pane);
    grid.appendChild(p.tile);
    render();
  });
  app.sessions.addEventListener('removed', (e) => {
    const p = panes.get(e.detail.key);
    if (p) { p.destroy(); panes.delete(e.detail.key); }
    render();
  });
  app.sessions.addEventListener('activate', () => { if (mode === 'grid') mode = 'tabs'; render(); });
  app.sessions.addEventListener('state', render);
  app.sessions.addEventListener('info', render);
  app.on('view-mode', (m) => setMode(m));

  render();
  return { onShow: render, setMode, get mode() { return mode; } };
}
