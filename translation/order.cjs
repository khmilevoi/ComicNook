const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { blockOrder } = require('./reading-order.js');

const page = JSON.parse(readFileSync(0, 'utf8'));
for (const box of page.dialogues) box.detected = true;
if (!page.panels?.length && page.framePixels) {
  // На плате детектор примонтирован рядом с сервером, в репозитории лежит в src/analysis.
  const root = join(__dirname, '..');
  const detector = [join(root, 'panels.js'), join(root, 'src', 'analysis', 'panels.js')].find(existsSync);
  if (detector) {
    const { width, height, data } = page.framePixels;
    page.panels = require(detector).detect({ width, height, data: Buffer.from(data, 'base64') });
  }
}
if (page.pixels) page.pixels.data = Buffer.from(page.pixels.data, 'base64');
process.stdout.write(JSON.stringify(blockOrder(page)));
