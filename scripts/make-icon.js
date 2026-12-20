// Renders build/icon.png and the Microsoft Store tiles in build/appx from the drawing below.
// Run: node scripts/make-icon.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const drawing = `<rect x="96" y="148" width="320" height="236" rx="34" fill="none" stroke="#fff" stroke-width="30"/>
  <path d="M176 148l26-40h108l26 40" fill="none" stroke="#fff" stroke-width="30" stroke-linejoin="round"/>
  <circle cx="256" cy="266" r="62" fill="none" stroke="#fff" stroke-width="30"/>
  <circle cx="362" cy="196" r="12" fill="#fff"/>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 512 512">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3B82F6"/><stop offset="1" stop-color="#1D4ED8"/></linearGradient></defs>
  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#g)"/>${drawing}</svg>`;

const build = path.join(__dirname, '..', 'build');
const out = [['icon.png', 512, 512, 1]];
// name, width, height, how much of the height the icon fills
for (const [name, w, h, fill] of [['Square44x44Logo', 44, 44, 1], ['Square150x150Logo', 150, 150, 0.56], ['Wide310x150Logo', 310, 150, 0.56], ['StoreLogo', 50, 50, 1], ['SmallTile', 71, 71, 0.7], ['LargeTile', 310, 310, 0.5]]) {
  out.push([`appx/${name}.png`, w, h, fill]);
  for (const s of [200, 400]) out.push([`appx/${name}.scale-${s}.png`, (w * s) / 100, (h * s) / 100, fill]);
}
// Taskbar, Start list and Explorer: without a coloured plate behind the icon.
for (const s of [16, 24, 32, 48, 256]) {
  for (const form of ['', '_altform-unplated', '_altform-lightunplated']) out.push([`appx/Square44x44Logo.targetsize-${s}${form}.png`, s, s, 1]);
}

(async () => {
  fs.mkdirSync(path.join(build, 'appx'), { recursive: true });
  const b = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
  const p = await b.newPage();
  for (const [file, w, h, fill] of out) {
    await p.setViewportSize({ width: w, height: h });
    const size = Math.round(h * fill);
    await p.setContent(`<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:transparent"><div style="width:${size}px;height:${size}px">${svg}</div></body></html>`);
    await p.screenshot({ path: path.join(build, file), omitBackground: true });
  }
  await b.close();
})();
