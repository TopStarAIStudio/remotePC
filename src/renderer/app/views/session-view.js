/**
 * One remote session's UI: live video stage with keyboard/mouse capture,
 * floating toolbar, state overlays and the file-transfer drawer.
 */
import { icon, esc, el, formatId, formatBytes, toast, cleanError } from '../lib/ui.js';

const api = window.velora;

const KEY_COMBOS = [
  { label: 'Start menu', codes: ['MetaLeft'], kbd: 'Win' },
  { label: 'Switch window', codes: ['AltLeft', 'Tab'], kbd: 'Alt+Tab' },
  { label: 'Task Manager', codes: ['ControlLeft', 'ShiftLeft', 'Escape'], kbd: 'Ctrl+Shift+Esc' },
  { label: 'Show desktop', codes: ['MetaLeft', 'KeyD'], kbd: 'Win+D' },
  { label: 'Run dialog', codes: ['MetaLeft', 'KeyR'], kbd: 'Win+R' },
  { label: 'File Explorer', codes: ['MetaLeft', 'KeyE'], kbd: 'Win+E' },
  { label: 'Close window', codes: ['AltLeft', 'F4'], kbd: 'Alt+F4' },
  { label: 'Print screen', codes: ['PrintScreen'], kbd: 'PrtSc' },
];

const BUSY_STATES = {
  connecting: ['Connecting', 'plug-zap'],
  negotiating: ['Securing connection', 'shield-check'],
  authenticating: ['Authenticating', 'key-round'],
  reconnecting: ['Reconnecting', 'refresh-cw'],
  waiting: ['Waiting for approval', 'user-check'],
};

export function createSessionPane(app, session) {
  const pane = el(`
    <div class="session-pane" data-key="${session.key}">
      <div class="stage" tabindex="0">
        <video autoplay playsinline muted></video>
        <div class="drop-hint">${icon('upload', 22)}&nbsp; Drop files to send them to the remote computer</div>
        <div class="banner hidden"></div>
        <div class="overlay"></div>
        <div class="session-toolbar"></div>
      </div>
      <aside class="file-drawer"></aside>
    </div>`);
  const stage = pane.querySelector('.stage');
  const video = pane.querySelector('video');
  const overlay = pane.querySelector('.overlay');
  const banner = pane.querySelector('.banner');
  const toolbar = pane.querySelector('.session-toolbar');
  const drawer = pane.querySelector('.file-drawer');

  const tile = el(`<div class="tile" data-key="${session.key}"><video autoplay playsinline muted></video><div class="tile-state"></div>
    <div class="tile-bar"><span class="dot"></span><div class="n"><b></b><span></span></div>
    <button class="btn sm icon ghost" data-close title="Disconnect">${icon('x', 15)}</button></div></div>`);
  const tileVideo = tile.querySelector('video');

  let actualSize = false;
  let popover = null;
  let filePath = '';
  let selected = null;
  let gotFrames = false;
  const transfers = new Map();

  // ------------------------------------------------------------ video
  session.addEventListener('stream', (e) => {
    video.srcObject = e.detail;
    tileVideo.srcObject = e.detail;
    gotFrames = false;
    video.play().catch(() => {});
    tileVideo.play().catch(() => {});
  });
  video.addEventListener('playing', () => { gotFrames = true; renderOverlay(); });
  video.addEventListener('resize', () => applySizeMode());

  function applySizeMode() {
    stage.classList.toggle('actual', actualSize);
    if (actualSize && video.videoWidth) {
      video.style.width = `${video.videoWidth / window.devicePixelRatio}px`;
      video.style.height = `${video.videoHeight / window.devicePixelRatio}px`;
    } else {
      video.style.width = '';
      video.style.height = '';
    }
  }

  // ------------------------------------------------------------ input capture
  function norm(e) {
    const vw = video.videoWidth; const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const r = video.getBoundingClientRect();
    let cw = r.width; let ch = r.height; let ox = 0; let oy = 0;
    if (!actualSize) {
      const s = Math.min(r.width / vw, r.height / vh);
      cw = vw * s; ch = vh * s; ox = (r.width - cw) / 2; oy = (r.height - ch) / 2;
    }
    const x = (e.clientX - r.left - ox) / cw;
    const y = (e.clientY - r.top - oy) / ch;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return { x: Math.round(x * 100000) / 100000, y: Math.round(y * 100000) / 100000 };
  }

  const canControl = () => session.state === 'connected' && session.permissions.control;
  let moveQueued = null;
  let held = 0;
  let lastPos = { x: 0.5, y: 0.5 };

  video.addEventListener('mousemove', (e) => {
    if (!canControl()) return;
    const p = norm(e);
    if (!p) return;
    lastPos = p;
    if (!moveQueued) requestAnimationFrame(() => { if (moveQueued) session.sendInput({ t: 'mm', ...moveQueued }); moveQueued = null; });
    moveQueued = p;
  });
  video.addEventListener('mousedown', (e) => {
    stage.focus();
    closePopover();
    if (!canControl()) return;
    const p = norm(e);
    if (!p) return;
    e.preventDefault();
    lastPos = p;
    held += 1;
    session.sendInput({ t: 'md', b: e.button, ...p });
  });
  window.addEventListener('mouseup', (e) => {
    if (!held || !canControl()) return;
    held = Math.max(0, held - 1);
    session.sendInput({ t: 'mu', b: e.button, ...(norm(e) || lastPos) });
  });
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  let wheelAcc = { x: 0, y: 0 };
  stage.addEventListener('wheel', (e) => {
    if (!canControl() || !e.target.closest('video')) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 40 : 1;
    wheelAcc.y += e.deltaY * k * 1.2;
    wheelAcc.x += e.deltaX * k * 1.2;
    if (Math.abs(wheelAcc.y) >= 30 || Math.abs(wheelAcc.x) >= 30) {
      session.sendInput({ t: 'mw', dx: Math.round(wheelAcc.x), dy: Math.round(wheelAcc.y) });
      wheelAcc = { x: 0, y: 0 };
    }
  }, { passive: false });

  stage.addEventListener('keydown', (e) => {
    if (!canControl() || e.target !== stage) return;
    e.preventDefault();
    session.sendInput({ t: 'kd', code: e.code, key: e.key });
  });
  stage.addEventListener('keyup', (e) => {
    if (!canControl() || e.target !== stage) return;
    e.preventDefault();
    session.sendInput({ t: 'ku', code: e.code });
  });
  stage.addEventListener('blur', () => { if (canControl()) session.sendInput({ t: 'kr' }); });

  // drag & drop upload
  stage.addEventListener('dragover', (e) => {
    if (session.state !== 'connected' || !session.permissions.files) return;
    e.preventDefault();
    stage.classList.add('dragging');
  });
  stage.addEventListener('dragleave', (e) => { if (e.target === stage || !stage.contains(e.relatedTarget)) stage.classList.remove('dragging'); });
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('dragging');
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    uploadPaths(paths);
  });

  // dim toolbar while working on the remote desktop
  let dimTimer = null;
  stage.addEventListener('mousemove', (e) => {
    toolbar.classList.remove('dim');
    clearTimeout(dimTimer);
    if (session.state === 'connected' && !toolbar.contains(e.target)) dimTimer = setTimeout(() => toolbar.classList.add('dim'), 2500);
  });

  // ------------------------------------------------------------ toolbar
  function renderToolbar() {
    const s = session;
    const connected = s.state === 'connected' || s.state === 'unstable';
    const displays = s.displays || [];
    toolbar.innerHTML = `
      <div class="meta"><b>${esc(s.name)}</b><span class="stats">${formatId(s.peerId)}</span></div>
      <div class="sep"></div>
      ${displays.length > 1 ? `<select class="input" data-a="display" title="Monitor">${displays.map((d) => `<option value="${esc(d.id)}" ${d.id === s.activeDisplay ? 'selected' : ''}>${esc(d.name.replace(' (primary)', ' ★'))} · ${d.width}×${d.height}</option>`).join('')}</select>` : ''}
      <select class="input" data-a="quality" title="Quality">
        <option value="speed" ${s.quality === 'speed' ? 'selected' : ''}>Speed</option>
        <option value="balanced" ${s.quality === 'balanced' ? 'selected' : ''}>Balanced</option>
        <option value="high" ${s.quality === 'high' ? 'selected' : ''}>Best quality</option>
      </select>
      <button class="tb-btn ${actualSize ? 'on' : ''}" data-a="size" data-tip="${actualSize ? 'Fit to window' : 'Actual size'}">${icon(actualSize ? 'shrink' : 'expand', 18)}</button>
      <button class="tb-btn" data-a="keys" data-tip="Send keys" ${s.permissions.control ? '' : 'disabled'}>${icon('keyboard', 18)}</button>
      <button class="tb-btn ${s.clipboardEnabled && s.permissions.clipboard ? 'on' : ''}" data-a="clip" data-tip="${s.permissions.clipboard ? 'Clipboard sync' : 'Clipboard not permitted'}">${icon(s.clipboardEnabled ? 'clipboard-check' : 'clipboard', 18)}</button>
      <button class="tb-btn ${drawer.classList.contains('open') ? 'on' : ''}" data-a="files" data-tip="${s.permissions.files ? 'File transfer' : 'Files not permitted'}">${icon('folder-open', 18)}</button>
      <button class="tb-btn" data-a="full" data-tip="Full screen">${icon(document.fullscreenElement === pane ? 'minimize' : 'maximize', 18)}</button>
      ${connected && !s.permissions.control ? `<span class="chip warn" title="The remote user did not allow control">${icon('eye', 13)} View only</span>` : ''}
      <div class="sep"></div>
      <button class="tb-btn danger" data-a="close" data-tip="Disconnect">${icon('power', 18)}</button>`;
    updateStats();
  }

  function updateStats() {
    const st = toolbar.querySelector('.stats');
    if (!st) return;
    const s = session.stats;
    if (session.state === 'connected' && s.width) {
      st.textContent = `${s.width}×${s.height} · ${s.fps}fps · ${(s.kbps / 1000).toFixed(1)}Mb/s${s.rtt != null ? ` · ${s.rtt}ms` : ''}`;
      st.title = `Codec ${s.codec}`;
    } else st.textContent = formatId(session.peerId);
  }

  toolbar.addEventListener('change', (e) => {
    const a = e.target.dataset.a;
    if (a === 'quality') { session.setQuality(e.target.value); api.invoke('settings:set', 'session.quality', e.target.value); }
    if (a === 'display') session.switchDisplay(e.target.value);
    stage.focus();
  });
  toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b || b.tagName === 'SELECT') return;
    const a = b.dataset.a;
    if (a === 'close') app.sessions.close(session.key);
    if (a === 'size') { actualSize = !actualSize; applySizeMode(); renderToolbar(); }
    if (a === 'full') {
      if (document.fullscreenElement) document.exitFullscreen(); else pane.requestFullscreen().catch(() => {});
    }
    if (a === 'clip') {
      if (!session.permissions.clipboard) { toast('The remote user has not allowed clipboard access.', 'warn'); return; }
      session.setClipboard(!session.clipboardEnabled);
      toast(session.clipboardEnabled ? 'Clipboard sync on' : 'Clipboard sync off', 'info', 1800);
    }
    if (a === 'files') toggleDrawer();
    if (a === 'keys') togglePopover(b);
  });
  document.addEventListener('fullscreenchange', () => renderToolbar());

  function closePopover() { if (popover) { popover.remove(); popover = null; } }
  function togglePopover(anchor) {
    if (popover) return closePopover();
    popover = el(`<div class="popover">${KEY_COMBOS.map((k, i) => `<button data-i="${i}">${icon('command', 15)} ${esc(k.label)} <kbd>${esc(k.kbd)}</kbd></button>`).join('')}
      <button data-type>${icon('clipboard', 15)} Type clipboard text</button></div>`);
    stage.appendChild(popover);
    const r = anchor.getBoundingClientRect(); const sr = stage.getBoundingClientRect();
    popover.style.left = `${Math.max(8, r.left - sr.left - 90)}px`;
    popover.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.type != null) {
        const text = await navigator.clipboard.readText().catch(() => '');
        if (text) session.sendInput({ t: 'type', text });
      } else session.sendInput({ t: 'combo', codes: KEY_COMBOS[Number(b.dataset.i)].codes });
      closePopover();
      stage.focus();
    });
    return undefined;
  }

  // ------------------------------------------------------------ overlays
  function renderOverlay() {
    const s = session;
    banner.classList.toggle('hidden', s.state !== 'unstable');
    if (s.state === 'unstable') banner.innerHTML = `${icon('wifi-off', 14)} ${esc(s.detail)}`;

    if (s.state === 'connected' || s.state === 'unstable') {
      if (gotFrames) { overlay.classList.add('hidden'); return; }
      overlay.classList.remove('hidden');
      overlay.innerHTML = `<div class="box"><div class="spinner"></div><h2>Starting video</h2><p>Connected to ${esc(s.name)}.</p></div>`;
      return;
    }
    overlay.classList.remove('hidden');
    const busy = BUSY_STATES[s.state];
    if (busy) {
      const waiting = s.state === 'waiting';
      overlay.innerHTML = `<div class="box glass">
        <div class="spinner"></div>
        <h2>${busy[0]}</h2>
        <p>${esc(s.detail || '')}</p>
        <p class="muted mono" style="font-size:12px">${esc(s.hostName ? `${s.hostName} · ` : '')}${formatId(s.peerId)}</p>
        ${waiting && (!s.challenge || s.challenge.unattended) ? `<div class="pw-row"><input class="input" type="password" placeholder="Unattended access password" data-pw><button class="btn primary" data-a="pw">${icon('key-round', 16)}</button></div>` : ''}
        <div class="actions"><button class="btn" data-a="cancel">Cancel</button></div>
      </div>`;
    } else {
      const ended = s.state === 'ended';
      overlay.innerHTML = `<div class="box glass">
        <div class="state-ico ${ended ? '' : 'bad'}">${icon(ended ? 'unplug' : 'circle-alert', 28)}</div>
        <h2>${ended ? 'Session ended' : 'Could not connect'}</h2>
        <p>${esc(s.detail || '')}</p>
        <div class="actions"><button class="btn primary" data-a="retry">${icon('refresh-cw', 16)} ${ended ? 'Reconnect' : 'Try again'}</button><button class="btn" data-a="cancel">Close tab</button></div>
      </div>`;
    }
  }

  overlay.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'cancel') app.sessions.close(session.key);
    if (b.dataset.a === 'retry') { gotFrames = false; session.retry(); }
    if (b.dataset.a === 'pw') submitPw();
  });
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-pw]')) submitPw(); });
  function submitPw() {
    const inp = overlay.querySelector('[data-pw]');
    if (inp && inp.value) session.submitPassword(inp.value).catch((err) => toast(cleanError(err), 'error'));
  }

  // ------------------------------------------------------------ file drawer
  function toggleDrawer(force) {
    const open = force ?? !drawer.classList.contains('open');
    if (open && !session.permissions.files) { toast('The remote user has not allowed file transfer.', 'warn'); return; }
    drawer.classList.toggle('open', open);
    if (open) { renderDrawer(); browse(filePath); }
    renderToolbar();
  }

  function renderDrawer() {
    drawer.innerHTML = `
      <div class="fd-head"><h3>${icon('folder-open', 16)} Remote files</h3><button class="btn ghost icon sm" data-f="close">${icon('x', 16)}</button></div>
      <div class="fd-path"><button class="btn ghost icon sm" data-f="up" title="Up">${icon('arrow-up', 15)}</button>
        <span class="p" title="">This PC</span><button class="btn ghost icon sm" data-f="refresh" title="Refresh">${icon('refresh-cw', 14)}</button></div>
      <div class="fd-list"><div class="muted" style="padding:14px">Loading…</div></div>
      <div class="fd-actions">
        <button class="btn sm" data-f="upload">${icon('upload', 15)} Upload here</button>
        <button class="btn sm primary" data-f="download" disabled>${icon('download', 15)} Download</button>
      </div>
      <div class="transfers"></div>`;
    renderTransfers();
  }

  async function browse(p) {
    const list = drawer.querySelector('.fd-list');
    if (!session.files) { list.innerHTML = '<div class="muted" style="padding:14px">Not connected.</div>'; return; }
    try {
      const res = await session.files.list(p);
      filePath = res.path || '';
      selected = null;
      drawer.querySelector('.fd-path .p').textContent = filePath || 'This PC';
      drawer.querySelector('.fd-path .p').title = filePath;
      drawer.querySelector('[data-f="up"]').disabled = !filePath;
      drawer.querySelector('[data-f="up"]').dataset.parent = res.parent ?? '';
      drawer.querySelector('[data-f="download"]').disabled = true;
      list.innerHTML = res.entries.length ? res.entries.map((en, i) => `
        <div class="fd-row" data-i="${i}">${icon(en.drive ? 'hard-drive' : en.dir ? 'folder' : 'file', 16)}
          <span class="n">${esc(en.name)}</span><span class="s">${en.dir ? '' : formatBytes(en.size)}</span></div>`).join('')
        : '<div class="muted" style="padding:14px">Empty folder</div>';
      list.onclick = (e) => {
        const row = e.target.closest('.fd-row');
        if (!row) return;
        list.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel'));
        row.classList.add('sel');
        selected = res.entries[Number(row.dataset.i)];
        drawer.querySelector('[data-f="download"]').disabled = !selected || selected.dir;
      };
      list.ondblclick = (e) => {
        const row = e.target.closest('.fd-row');
        if (!row) return;
        const en = res.entries[Number(row.dataset.i)];
        if (en.dir) browse(en.path); else download(en);
      };
    } catch (e) {
      list.innerHTML = `<div class="muted" style="padding:14px">${icon('circle-alert', 15)} ${esc(cleanError(e))}</div>`;
    }
  }

  drawer.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    const f = b.dataset.f;
    if (f === 'close') toggleDrawer(false);
    if (f === 'up') browse(b.dataset.parent || '');
    if (f === 'refresh') browse(filePath);
    if (f === 'upload') uploadPaths(await api.invoke('dialog:open-files'));
    if (f === 'download' && selected && !selected.dir) download(selected);
    if (f === 'show') api.invoke('app:show-in-folder', b.dataset.path);
    if (f === 'cancel') session.files && session.files.cancel(Number(b.dataset.tid));
  });

  function uploadPaths(paths) {
    if (!paths || !paths.length) return;
    if (!session.files || !session.permissions.files) { toast('File transfer is not available.', 'warn'); return; }
    for (const p of paths) {
      session.files.upload(p, filePath).catch((err) => toast(`Upload failed: ${cleanError(err)}`, 'error'));
    }
    if (!drawer.classList.contains('open')) toggleDrawer(true);
  }

  function download(entry) {
    if (!session.files) return;
    session.files.download(entry.path, null);
  }

  session.addEventListener('transfer', (e) => {
    const t = e.detail;
    transfers.set(t.tid, t);
    if (t.state === 'completed') {
      toast(`${t.dir === 'up' ? 'Sent' : 'Received'} ${t.name}`, 'ok');
      if (t.dir === 'up' && drawer.classList.contains('open')) browse(filePath);
    }
    if (t.state === 'failed') toast(`Transfer failed: ${t.name} (${t.error || 'error'})`, 'error');
    renderTransfers();
  });

  function renderTransfers() {
    const box = drawer.querySelector('.transfers');
    if (!box) return;
    const list = [...transfers.values()].slice(-12).reverse();
    box.classList.toggle('hidden', !list.length);
    box.innerHTML = list.map((t) => {
      const pct = t.size ? Math.min(100, (t.done / t.size) * 100) : (t.state === 'completed' ? 100 : 0);
      const speed = t.done && t.startedAt ? formatBytes(t.done / Math.max(0.5, (Date.now() - t.startedAt) / 1000)) : '';
      const active = !['completed', 'failed', 'cancelled'].includes(t.state);
      return `<div class="transfer">
        <div class="line1">${icon(t.dir === 'up' ? 'arrow-up-from-line' : 'arrow-down-to-line', 14)}<span class="n">${esc(t.name)}</span>
          ${t.state === 'completed' && t.dir === 'down' && t.path ? `<button class="btn ghost icon sm" data-f="show" data-path="${esc(t.path)}" title="Show in folder">${icon('external-link', 13)}</button>` : ''}
          ${active ? `<button class="btn ghost icon sm" data-f="cancel" data-tid="${t.tid}" title="Cancel">${icon('x', 13)}</button>` : ''}</div>
        <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
        <div class="line2"><span>${t.state === 'transferring' ? `${formatBytes(t.done)} / ${formatBytes(t.size)}` : esc(t.state)}${t.error ? ` · ${esc(t.error)}` : ''}</span><span>${active && speed ? `${speed}/s` : formatBytes(t.size)}</span></div>
      </div>`;
    }).join('');
  }

  // ------------------------------------------------------------ tile (grid)
  function renderTile() {
    const s = session;
    tile.querySelector('b').textContent = s.name;
    tile.querySelector('.tile-bar .n span').textContent = `${formatId(s.peerId)} · ${s.state}`;
    const dot = tile.querySelector('.tile-bar .dot');
    dot.className = `dot ${s.state === 'connected' ? 'ok' : ['failed', 'ended'].includes(s.state) ? 'danger' : 'warn pulse'}`;
    const st = tile.querySelector('.tile-state');
    st.classList.toggle('hidden', s.state === 'connected' && gotFrames);
    st.textContent = s.state === 'connected' ? 'Starting video…' : (s.detail || s.state);
  }
  tile.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { e.stopPropagation(); app.sessions.close(session.key); return; }
    app.sessions.activate(session.key);
    app.emit('view-mode', 'tabs');
  });

  // ------------------------------------------------------------ wiring
  const refresh = () => { renderToolbar(); renderOverlay(); renderTile(); };
  session.addEventListener('state', () => {
    if (!['connected', 'unstable'].includes(session.state)) gotFrames = false;
    if (session.state === 'connected') setTimeout(() => stage.focus(), 50);
    if (!['connected', 'unstable'].includes(session.state) && drawer.classList.contains('open') && session.state !== 'reconnecting') drawer.classList.remove('open');
    refresh();
  });
  session.addEventListener('info', refresh);
  session.addEventListener('stats', () => { updateStats(); renderTile(); });
  session.addEventListener('notice', (e) => toast(e.detail.text, e.detail.level));
  session.addEventListener('files-ready', () => { if (drawer.classList.contains('open')) browse(filePath); });
  video.addEventListener('playing', renderTile);
  refresh();

  return {
    pane,
    tile,
    focus() { stage.focus(); },
    destroy() {
      video.srcObject = null;
      tileVideo.srcObject = null;
      pane.remove();
      tile.remove();
    },
  };
}
