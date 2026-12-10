'use strict';
/** Desktop notifications, filtered by the user's per-category settings. */
const { Notification } = require('electron');

class Notifier {
  constructor({ settings, icon, log }) {
    this.settings = settings;
    this.icon = icon;
    this.log = log || (() => {});
    this.sent = [];
  }

  notify(category, title, body, onClick) {
    const n = this.settings.get('notifications') || {};
    this.sent.push({ category, title, body, at: Date.now(), shown: false });
    if (this.sent.length > 50) this.sent.shift();
    if (!n.enabled || n[category] === false) return;
    if (!Notification.isSupported()) return;
    try {
      const notification = new Notification({ title, body, icon: this.icon, silent: category === 'fileReceived' });
      if (onClick) notification.on('click', onClick);
      notification.show();
      this.sent[this.sent.length - 1].shown = true;
    } catch (e) {
      this.log(`notification failed: ${e.message}`);
    }
  }
}

module.exports = { Notifier };
