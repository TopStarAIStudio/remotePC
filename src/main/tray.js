'use strict';
/** System tray icon with connection controls and live session status. */
const { Tray, Menu, clipboard, nativeImage } = require('electron');
const { formatId } = require('../shared/id');

class TrayController {
  constructor(ctx) {
    this.ctx = ctx; // { icons: {normal, active}, identity, settings, host, windows, getClientSessions, actions }
    this.tray = new Tray(ctx.icons.normal || nativeImage.createEmpty());
    this.tray.on('click', () => ctx.windows.showMain());
    this.tray.on('double-click', () => ctx.windows.showMain());
    this.refresh();
  }

  refresh() {
    const { identity, settings, host, windows, actions } = this.ctx;
    const incoming = host.list();
    const activeIn = incoming.filter((s) => s.state === 'active');
    const outgoing = this.ctx.getClientSessions();
    const busy = activeIn.length > 0;
    const status = this.ctx.signalingState();

    this.tray.setImage(busy ? this.ctx.icons.active : this.ctx.icons.normal);
    const tip = [`Velora Remote - ${formatId(identity.id)}`, `Server: ${status}`];
    if (busy) tip.push(`BEING ACCESSED by ${activeIn.map((s) => s.peerName).join(', ')}`);
    if (outgoing.length) tip.push(`${outgoing.length} outgoing session(s)`);
    this.tooltip = tip.join('\n').slice(0, 127);
    this.busy = busy;
    this.tray.setToolTip(this.tooltip);

    const template = [
      { label: `Velora Remote`, enabled: false },
      { label: `Your ID: ${formatId(identity.id)}`, click: () => clipboard.writeText(identity.id) },
      { label: `Status: ${status === 'online' ? 'Online' : status === 'connecting' ? 'Connecting…' : 'Offline'}`, enabled: false },
      { type: 'separator' },
    ];

    if (activeIn.length) {
      template.push({ label: `● This computer is being accessed (${activeIn.length})`, enabled: false });
      for (const s of activeIn) {
        template.push({
          label: `${s.peerName} (${formatId(s.peerId)})`,
          submenu: [
            { label: 'Allow keyboard & mouse', type: 'checkbox', checked: s.permissions.control, click: (m) => host.setPermissions(s.sid, { control: m.checked }) },
            { label: 'Allow clipboard', type: 'checkbox', checked: s.permissions.clipboard, click: (m) => host.setPermissions(s.sid, { clipboard: m.checked }) },
            { label: 'Allow file transfer', type: 'checkbox', checked: s.permissions.files, click: (m) => host.setPermissions(s.sid, { files: m.checked }) },
            { type: 'separator' },
            { label: 'Disconnect', click: () => host.end(s.sid, 'closed-by-host') },
          ],
        });
      }
      template.push({ label: 'Disconnect all incoming', click: () => host.endAll('closed-by-host') });
      template.push({ type: 'separator' });
    }

    if (outgoing.length) {
      template.push({ label: `Outgoing sessions (${outgoing.length})`, enabled: false });
      for (const c of outgoing) {
        template.push({
          label: `${c.name || formatId(c.peerId)} - ${c.state}`,
          submenu: [
            { label: 'Show', click: () => windows.showMain(`session:${c.key}`) },
            { label: 'Disconnect', click: () => actions.closeClientSession(c.key) },
          ],
        });
      }
      template.push({ type: 'separator' });
    }

    template.push(
      { label: 'New connection…', click: () => windows.showMain('home') },
      { label: 'Open Velora Remote', click: () => windows.showMain() },
      { type: 'separator' },
      {
        label: 'Accept incoming connections',
        type: 'checkbox',
        checked: !!settings.get('security.acceptIncoming'),
        click: (m) => actions.setSetting('security.acceptIncoming', m.checked),
      },
      {
        label: 'Unattended access',
        type: 'checkbox',
        enabled: !!settings.get('security.unattended.key'),
        checked: !!settings.get('security.unattended.enabled'),
        click: (m) => actions.setSetting('security.unattended.enabled', m.checked),
      },
      { label: 'Settings', click: () => windows.showMain('settings') },
      { type: 'separator' },
      { label: 'Quit Velora Remote', click: () => actions.quit() },
    );
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  balloon(title, content) {
    try { this.tray.displayBalloon({ title, content, iconType: 'info' }); } catch { /* ignore */ }
  }

  destroy() { this.tray.destroy(); }
}

module.exports = { TrayController };
