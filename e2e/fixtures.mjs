import { exampleProfile } from '../test/helpers/profile.cjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Resvg } from '@resvg/resvg-js';

export { expect };

export const books = [
  { id: 'orbit', title: 'Орбита', pages: 8 },
  { id: 'beacon', title: 'Маяк', pages: 5 },
  { id: 'atlas', title: 'Атлас ночного неба', pages: 6 },
];

// Use geometric shapes without text or platform fonts. Pages are deliberately
// distinct, so a stale image after turning a page is visible in the baseline.
function illustration(index, page) {
  const color = ['#184360', '#8a283a', '#155046'][index];
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200">
    <rect width="800" height="1200" fill="${color}"/>
    <circle cx="${200 + page * 50}" cy="440" r="180" fill="#ffbe67"/>
    <path d="M0 860L560 650L800 840V1200H0Z" fill="#0c1e39"/>
    <path d="M0 920L800 780V1200H0Z" fill="#060d21"/>
  </svg>`).render().asPng();
}

// Never expose public/library, user files, or a live sync/translation service.
async function serve() {
  const files = new Map();
  for (const [file, type] of [
    ['index.html', 'text/html; charset=utf-8'],
    ['sw.js', 'text/javascript'],
    ['manifest.webmanifest', 'application/manifest+json'],
    ['icon-192.png', 'image/png'],
    ['icon-512.png', 'image/png'],
    ['icon-maskable.png', 'image/png'],
  ]) {
    files.set('/' + file, [type, await readFile(new URL('../public/' + file, import.meta.url))]);
  }
  // Three visible titles and the total are part of the accepted dialog screenshots.
  const profile = exampleProfile();
  profile.guide.title = 'Думсдей';
  profile.guide.tree[0].title = 'Путь к Бесконечности';
  profile.guide.tree[0].children[0].title = 'Столкновение миров';
  profile.curatedArcs[0].title = 'Transmetropolitan';
  for (let i = profile.defaults.length; i < 103; i++) {
    profile.defaults.push({ id: String(900000 + i), title: 'Пробный выпуск #' + i, chapter: 'Other' });
  }
  const [type, bytes] = files.get('/index.html');
  const marker = 'id="libraryProfile">{}</script>';
  if (!bytes.includes(marker)) throw Error('Run pnpm build without a private library profile');
  files.set('/index.html', [type, bytes.toString().replace(marker, () =>
    'id="libraryProfile">' + JSON.stringify(profile) + '</script>')]);
  files.set('/', files.get('/index.html'));
  for (const book of books) {
    files.set('/api/translation/' + book.id + '/layout', ['application/json',
      JSON.stringify({ version: 1, id: book.id, count: book.pages, pages: {} })]);
  }
  files.set('/library/index.json', ['application/json', JSON.stringify(books)]);
  files.set('/api/progress', ['application/json', '[]']);
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const image = /^\/library\/([a-z]+)\/(cover|[1-9]\d*)\.jpg$/.exec(path);
    if (image && !files.has(path)) {
      const index = books.findIndex(book => book.id === image[1]);
      const page = image[2] === 'cover' ? 0 : Number(image[2]);
      if (index >= 0 && page <= books[index].pages) {
        files.set(path, ['image/png', illustration(index, page)]);
      }
    }
    const [type, body] = files.get(path) ?? ['text/plain', 'Missing fixture'];
    res.writeHead(files.has(path) ? 200 : 404, { 'Content-Type': type });
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

export const test = base.extend({
  origin: [async ({}, use) => {
    const server = await serve();
    try {
      await use('http://127.0.0.1:' + server.address().port);
    } finally {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    }
  }, { scope: 'worker' }],
  baseURL: async ({ origin }, use) => use(origin),
  page: async ({ page, origin }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.context().route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.clock.setFixedTime(new Date('2026-01-15T12:00:00Z'));
    await use(page);
    expect(errors).toEqual([]);
  },
});

export async function snapshot(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // Sync may replace the entire shelf. Re-query visible images on each frame
  // instead of decoding a detached image from the previous render.
  await page.waitForFunction(() => [...document.images].every(image => {
    const box = image.getBoundingClientRect();
    return !image.src || !box.width || !box.height || box.bottom <= 0 ||
      box.top >= innerHeight || (image.complete && image.naturalWidth > 0);
  }));
  await expect(page).toHaveScreenshot(name + '.png');
}
