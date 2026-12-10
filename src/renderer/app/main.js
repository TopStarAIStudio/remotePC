/** Main window bootstrap: app state, navigation, global status. */
import { icon, esc, formatId, $, $$, toast } from './lib/ui.js';
import { SessionManager } from './lib/session-manager.js';
import { mountHome } from './views/home.js';
import { mountSessions } from './views/sessions.js';
import { mountDevices } from './views/devices.js';
import { mountSettings } from './views/settings.js';

const api = window.velora;

const app = {
  info: null,
  settings: null,
  net: null,
  host: [],
  book: { devices: [], history: [], trusted: [] },
  presence: {},
  view: 'home',
  bus: new EventTarget(),
  emit(type, detail) { this.bus.dispatchEvent(new CustomEvent(type, { detail })); },
  on(type, fn) { this.bus.addEventListener(type, (e) => fn(e.detail)); },
  navigate,
  async refreshBook() {
    this.book = await api.invoke('devices:list');
    const ids = this.book.devices.map((d) => d.id);
    if (ids.length) this.presence = await api.invoke('signal:presence', ids);
    this.emit('book', this.book);
  },
  async setSetting(key, value) {
    this.settings = await api.invoke('settings:set', key, value);
    this.emit('settings', this.settings);
    return this.settings;
  },
};
window.__velora = app; // handy for diagnostics / automated tests

const NAV = {
  home: { label: 'Connect', icon: 'house' },
  sessions: { label: 'Sessions', icon: 'layout-grid' },
  devices: { label: 'Devices', icon: 'users' },
  settings: { label: 'Settings', icon: 'settings' },
};

const views = {};

function navigate(route) {
  let view = route;
  if (route && route.startsWith('session:')) {
    view = 'sessions';
    app.sessions.activate(route.slice(8));
  }
  if (!NAV[view]) view = 'home';
  app.view = view;
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.nav === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === view));
  if (views[view] && views[view].onShow) views[view].onShow();
}

function renderNav() {
  for (const b of $$('.nav-btn')) {
    const n = NAV[b.dataset.nav];
    const count = b.dataset.nav === 'sessions' ? app.sessions.list().length : 0;
    b.innerHTML = `${icon(n.icon, 18)}<span>${n.label}</span>${count ? `<span class="badge">${count}</span>` : ''}`;
  }
}

function renderStatus() {
  const pill = $('#status-pill');
  const st = app.net ? app.net.signaling : 'offline';
  const cls = st === 'online' ? 'ok' : st === 'connecting' ? 'warn' : 'danger';
  const text = st === 'online' ? (app.net.role === 'server' ? 'Online · hosting LAN relay' : 'Online') : st === 'connecting' ? 'Connecting…' : 'Offline';
  pill.className = `chip status-pill ${cls}`;
  pill.innerHTML = `<span class="dot ${cls}${st === 'connecting' ? ' pulse' : ''}"></span><span>${text}</span>`;
  pill.title = app.net ? `Rendezvous: ${app.net.url || '—'}` : '';
}

function renderMe() {
  const s = app.settings;
  const accepting = s && s.security.acceptIncoming;
  $('#me-card').innerHTML = `
    <div class="k">This desk</div>
    <div class="row"><div class="v grad-text">${formatId(app.info.id)}</div>
      <button class="btn ghost icon sm" id="me-copy" title="Copy ID">${icon('copy', 15)}</button></div>
    <div class="sub"><span class="dot ${accepting ? 'ok' : ''}"></span>${accepting ? 'Accepting connections' : 'Not accepting'}</div>`;
  $('#me-copy').onclick = () => { navigator.clipboard.writeText(app.info.id); toast('ID copied to clipboard', 'ok'); };
}

function renderAlert() {
  const active = app.host.filter((s) => s.state === 'active');
  const strip = $('#alert-strip');
  strip.classList.toggle('show', active.length > 0);
  if (active.length) {
    strip.innerHTML = `<span class="dot danger pulse"></span>Being accessed by ${esc(active.map((s) => s.peerName).join(', '))}`;
    strip.onclick = () => navigate('home');
  }
}

async function boot() {
  $('#brand-mark').innerHTML = '<svg width="14" height="14" viewBox="0 0 256 256"><path d="M56 64 L128 196 L200 64" fill="none" stroke="#fff" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const [info, settings, net, host] = await Promise.all([
    api.invoke('app:info'), api.invoke('settings:get'), api.invoke('net:status'), api.invoke('host:list'),
  ]);
  Object.assign(app, { info, settings, net, host });
  app.sessions = new SessionManager(app);

  views.home = mountHome(app, $('[data-view="home"]'));
  views.sessions = mountSessions(app, $('[data-view="sessions"]'));
  views.devices = mountDevices(app, $('[data-view="devices"]'));
  views.settings = mountSettings(app, $('[data-view="settings"]'));

  $$('.nav-btn').forEach((b) => { b.onclick = () => navigate(b.dataset.nav); });
  renderNav(); renderStatus(); renderMe(); renderAlert();

  for (const ev of ['added', 'removed']) app.sessions.addEventListener(ev, renderNav);

  api.on('net:status', (st) => {
    const wasOnline = app.net && app.net.signaling === 'online';
    app.net = st;
    renderStatus();
    app.emit('net', st);
    if (st.signaling === 'online' && !wasOnline) app.refreshBook();
  });
  api.on('host:sessions', (list) => { app.host = list; renderAlert(); app.emit('host', list); });
  api.on('settings:changed', (s) => { app.settings = s; renderMe(); app.emit('settings', s); });
  api.on('app:navigate', (route) => navigate(route));

  app.on('settings', renderMe);
  await app.refreshBook().catch(() => {});
  setInterval(() => { if (app.net && app.net.signaling === 'online') app.refreshBook().catch(() => {}); }, 15000);
  navigate('home');
  document.body.dataset.ready = '1';
}

boot().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<pre style="padding:20px;color:#fda4af">Failed to start: ${esc(e.stack || e)}</pre>`;
});
