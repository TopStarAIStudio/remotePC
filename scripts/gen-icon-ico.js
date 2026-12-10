'use strict';
/** Packs build/ico/*.png into build/icon.ico for the Windows executable and installer. */
const fs = require('fs');
const path = require('path');

(async () => {
  const pngToIco = (await import('png-to-ico')).default;
  const dir = path.join(__dirname, '..', 'build', 'ico');
  const files = [16, 24, 32, 48, 64, 128, 256].map((s) => path.join(dir, `${s}.png`));
  const buf = await pngToIco(files);
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.ico'), buf);
  console.log('build/icon.ico written', buf.length, 'bytes');
})();
