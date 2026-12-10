'use strict';
/** Velora logo as SVG (shared by icon generation). */
function logoSvg({ size = 256, badge = false } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#b65cff"/><stop offset=".5" stop-color="#6d5dfc"/><stop offset="1" stop-color="#22b0ff"/>
    </linearGradient>
    <radialGradient id="h" cx=".25" cy=".15" r=".9">
      <stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="10" y="10" width="236" height="236" rx="62" fill="url(#g)"/>
  <rect x="10" y="10" width="236" height="236" rx="62" fill="url(#h)"/>
  <rect x="10.5" y="10.5" width="235" height="235" rx="61.5" fill="none" stroke="#fff" stroke-opacity=".22"/>
  <path d="M66 74 L128 186 L190 74" fill="none" stroke="#fff" stroke-width="28" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M104 74 L128 118 L152 74" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
  ${badge ? '<circle cx="204" cy="204" r="48" fill="#0b0b10"/><circle cx="204" cy="204" r="36" fill="#f43f5e"/>' : ''}
</svg>`;
}
module.exports = { logoSvg };
