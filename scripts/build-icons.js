'use strict';
/** Renders the logo to PNG files in build/ using Electron's offscreen renderer. Run: npx electron scripts/build-icons.js */
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { logoSvg } = require('./logo');

const OUT = path.join(__dirname, '..', 'build');

async function render(svg, size, height = size) {
  const win = new BrowserWindow({ width: size, height, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  win.webContents.setFrameRate(30);
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`;
  let last = null;
  win.webContents.on('paint', (_e, _dirty, image) => { last = image; });
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  const start = Date.now();
  while ((!last || Date.now() - start < 300) && Date.now() - start < 5000) {
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 50));
  }
  win.destroy();
  if (!last) throw new Error('no frame painted');
  return last.resize({ width: size, height, quality: 'best' }).toPNG();
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(path.join(OUT, 'ico'), { recursive: true });
  const { nativeImage } = require('electron');
  const sheet = nativeImage.createFromBuffer(await render(`<div style="display:flex">${logoSvg({ size: 512 })}${logoSvg({ size: 512, badge: true })}</div>`, 1024, 512));
  const base = sheet.crop({ x: 0, y: 0, width: 512, height: 512 }).toPNG();
  const badge = sheet.crop({ x: 512, y: 0, width: 512, height: 512 }).toPNG();
  const at = (png, s) => nativeImage.createFromBuffer(png).resize({ width: s, height: s, quality: 'best' }).toPNG();
  fs.writeFileSync(path.join(OUT, 'icon.png'), base);
  fs.writeFileSync(path.join(OUT, 'tray.png'), at(base, 32));
  fs.writeFileSync(path.join(OUT, 'tray-active.png'), at(badge, 32));
  for (const s of [16, 24, 32, 48, 64, 128, 256]) fs.writeFileSync(path.join(OUT, 'ico', `${s}.png`), at(base, s));
  console.log('icons written to', OUT);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
