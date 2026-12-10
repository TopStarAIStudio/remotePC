'use strict';
/**
 * Native input injection through the Win32 SendInput API (via koffi FFI).
 * Coordinates arrive normalized (0..1) relative to the captured display and
 * are mapped to physical virtual-desktop pixels here.
 */
const { screen } = require('electron');
const { codeToVk, EXTENDED } = require('./keymap');

let api = null;
function loadApi() {
  if (api) return api;
  if (process.platform !== 'win32') throw new Error('Input injection is only implemented for Windows');
  const koffi = require('koffi');
  const MOUSEINPUT = koffi.struct('VEL_MOUSEINPUT', {
    dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
  });
  const KEYBDINPUT = koffi.struct('VEL_KEYBDINPUT', {
    wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
  });
  const HARDWAREINPUT = koffi.struct('VEL_HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
  const UNION = koffi.union('VEL_INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
  const INPUT = koffi.struct('VEL_INPUT', { type: 'uint32', u: UNION });
  const POINT = koffi.struct('VEL_POINT', { x: 'long', y: 'long' });
  const user32 = koffi.load('user32.dll');
  api = {
    size: koffi.sizeof(INPUT),
    SendInput: user32.func('uint32 __stdcall SendInput(uint32 cInputs, VEL_INPUT *pInputs, int cbSize)'),
    SetCursorPos: user32.func('bool __stdcall SetCursorPos(int x, int y)'),
    GetCursorPos: user32.func('bool __stdcall GetCursorPos(_Out_ VEL_POINT *p)'),
    GetSystemMetrics: user32.func('int __stdcall GetSystemMetrics(int nIndex)'),
    MapVirtualKeyW: user32.func('uint32 __stdcall MapVirtualKeyW(uint32 uCode, uint32 uMapType)'),
    POINT,
  };
  return api;
}

const MOUSE = {
  MOVE: 0x0001, LEFTDOWN: 0x0002, LEFTUP: 0x0004, RIGHTDOWN: 0x0008, RIGHTUP: 0x0010,
  MIDDLEDOWN: 0x0020, MIDDLEUP: 0x0040, XDOWN: 0x0080, XUP: 0x0100, WHEEL: 0x0800,
  HWHEEL: 0x01000, VIRTUALDESK: 0x4000, ABSOLUTE: 0x8000,
};
const KEY = { EXTENDED: 0x1, KEYUP: 0x2, UNICODE: 0x4 };
const BUTTONS = {
  0: [MOUSE.LEFTDOWN, MOUSE.LEFTUP, 0],
  1: [MOUSE.MIDDLEDOWN, MOUSE.MIDDLEUP, 0],
  2: [MOUSE.RIGHTDOWN, MOUSE.RIGHTUP, 0],
  3: [MOUSE.XDOWN, MOUSE.XUP, 1],
  4: [MOUSE.XDOWN, MOUSE.XUP, 2],
};

function mouseInput(dwFlags, dx = 0, dy = 0, mouseData = 0) {
  return { type: 0, u: { mi: { dx, dy, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } } };
}
function keyInput(wVk, wScan, dwFlags) {
  return { type: 1, u: { ki: { wVk, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } };
}

class InputInjector {
  constructor() {
    this.pressed = new Map(); // owner -> Set(code)
    this.buttons = new Map(); // owner -> Set(button)
  }

  /** Physical rectangle of an Electron display. */
  static physicalRect(display) {
    if (process.platform === 'win32' && screen.dipToScreenRect) return screen.dipToScreenRect(null, display.bounds);
    return display.bounds;
  }

  toPhysical(display, nx, ny) {
    const r = InputInjector.physicalRect(display);
    const cx = Math.min(Math.max(Number(nx) || 0, 0), 0.99999);
    const cy = Math.min(Math.max(Number(ny) || 0, 0), 0.99999);
    return { x: Math.floor(r.x + cx * r.width), y: Math.floor(r.y + cy * r.height) };
  }

  _send(inputs) {
    const a = loadApi();
    for (const inp of inputs) a.SendInput(1, [inp], a.size);
  }

  moveTo(x, y) {
    const a = loadApi();
    const vx = a.GetSystemMetrics(76); const vy = a.GetSystemMetrics(77);
    const vw = a.GetSystemMetrics(78); const vh = a.GetSystemMetrics(79);
    const dx = Math.round(((x - vx) * 65536) / vw);
    const dy = Math.round(((y - vy) * 65536) / vh);
    this._send([mouseInput(MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK, dx, dy)]);
    a.SetCursorPos(x, y); // exact placement (SendInput normalization can be off by 1px)
  }

  cursorPos() {
    const a = loadApi();
    const p = {};
    a.GetCursorPos(p);
    return p;
  }

  button(owner, b, down) {
    const spec = BUTTONS[b];
    if (!spec) return;
    const set = this.buttons.get(owner) || new Set();
    this.buttons.set(owner, set);
    if (down) set.add(b); else set.delete(b);
    this._send([mouseInput(down ? spec[0] : spec[1], 0, 0, spec[2])]);
  }

  wheel(dx, dy) {
    const inputs = [];
    // DOM deltaY > 0 scrolls down; Windows WHEEL > 0 scrolls up.
    if (dy) inputs.push(mouseInput(MOUSE.WHEEL, 0, 0, Math.round(-dy) | 0));
    if (dx) inputs.push(mouseInput(MOUSE.HWHEEL, 0, 0, Math.round(dx) | 0));
    this._send(inputs);
  }

  key(owner, code, down) {
    const vk = codeToVk(code);
    if (vk == null) return false;
    const a = loadApi();
    const scan = a.MapVirtualKeyW(vk, 0) & 0xffff;
    let flags = EXTENDED.has(code) ? KEY.EXTENDED : 0;
    if (!down) flags |= KEY.KEYUP;
    const set = this.pressed.get(owner) || new Set();
    this.pressed.set(owner, set);
    if (down) set.add(code); else set.delete(code);
    this._send([keyInput(vk, scan, flags)]);
    return true;
  }

  /** Types arbitrary text using KEYEVENTF_UNICODE (used for paste-as-typing). */
  typeText(text) {
    const inputs = [];
    for (const ch of String(text).slice(0, 4096)) {
      const units = ch.length === 2 ? [ch.charCodeAt(0), ch.charCodeAt(1)] : [ch.charCodeAt(0)];
      for (const u of units) {
        inputs.push(keyInput(0, u, KEY.UNICODE), keyInput(0, u, KEY.UNICODE | KEY.KEYUP));
      }
    }
    this._send(inputs);
  }

  combo(owner, codes) {
    for (const c of codes) this.key(owner, c, true);
    for (const c of [...codes].reverse()) this.key(owner, c, false);
  }

  /** Releases everything a session still holds down (blur, disconnect, revoke). */
  releaseAll(owner) {
    const keys = this.pressed.get(owner);
    if (keys) for (const code of [...keys]) this.key(owner, code, false);
    const btns = this.buttons.get(owner);
    if (btns) for (const b of [...btns]) this.button(owner, b, false);
    this.pressed.delete(owner);
    this.buttons.delete(owner);
  }
}

module.exports = { InputInjector };
