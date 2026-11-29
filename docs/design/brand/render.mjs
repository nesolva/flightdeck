// Renders the brand SVGs to PNG with headless Chrome. Usage: node render.mjs <brandDir> <tmpDir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const brand = resolve(process.argv[2]);
const tmp = resolve(process.argv[3]);
const out = join(brand, 'png');
mkdirSync(out, { recursive: true });
mkdirSync(tmp, { recursive: true });
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function shot(htmlPath, png, w, h) {
  execFileSync(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--default-background-color=00000000', `--window-size=${w},${h}`,
    `--screenshot=${png}`, `file://${htmlPath}`,
  ], { stdio: 'ignore' });
}

function svgAt(svg, png, size, color) {
  const html = join(tmp, `${png}.html`);
  const style = color ? `color:${color};` : '';
  // Inline <svg> through <object>-free <img> would drop currentColor, so mark.svg is inlined via fetch-free embed below.
  writeFileSync(html, `<!doctype html><html><body style="margin:0;background:transparent;${style}">` +
    `<img src="file://${join(brand, svg)}" width="${size}" height="${size}" style="display:block"></body></html>`);
  shot(html, join(out, png), size, size);
}

const sizes = [16, 32, 64, 128, 256, 512, 1024];
for (const theme of ['dark', 'light']) {
  for (const s of sizes) svgAt(`icon-${theme}.svg`, `icon-${theme}-${s}.png`, s);
  for (const s of [192, 512]) svgAt(`icon-${theme}-maskable.svg`, `icon-${theme}-maskable-${s}.png`, s);
}
svgAt('icon-dark-maskable.svg', 'apple-touch-icon.png', 180);

// Menu bar template images: black on transparent, 18pt at 1x and 2x.
const markHtml = (size) => {
  const p = join(tmp, `mark-${size}.html`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824" width="${size}" height="${size}" style="display:block;color:#000">` +
    `<path fill="currentColor" fill-rule="evenodd" d="M285 100 H739 A185 185 0 0 1 924 285 V488 H100 V285 A185 185 0 0 1 285 100 Z M270 437 H600 V292 L768 488 H270 Z"/>` +
    `<path fill="currentColor" fill-rule="evenodd" d="M100 536 H924 V739 A185 185 0 0 1 739 924 H285 A185 185 0 0 1 100 739 Z M270 536 H768 L600 732 V587 H270 Z"/></svg>`;
  writeFileSync(p, `<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
  return p;
};
shot(markHtml(18), join(out, 'menubar-template.png'), 18, 18);
shot(markHtml(36), join(out, 'menubar-template@2x.png'), 36, 36);

shot(join(brand, 'social-preview.html'), join(brand, 'social-preview.png'), 1280, 640);
console.log('done');
