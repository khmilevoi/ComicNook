import { readMaps, readProfile } from './tools/library-profile.mjs';
import { build } from 'vite';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Resvg } from '@resvg/resvg-js';

export async function buildPanel(directory) {
  const read = (file) => readFileSync('src/' + file, 'utf8');
  const source = read('index.html');
  const profile = readProfile(directory);
  const {map,sizes} = readMaps(directory);
  const json = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const covers = json(profile.coverPages || {});
  const manifest = read('manifest.webmanifest');
  const assets = new Map([['manifest.webmanifest', manifest]]);
  // Use the site's existing two-panel mark, leaving a safe zone for Android launchers.
  const mark = decodeURIComponent(source.match(/href="data:image\/svg\+xml,([^"]+)"/)[1]).match(
    /<path [^>]+\/>/,
  )[0];
  for (const { src, sizes, purpose } of JSON.parse(manifest).icons) {
    const width = parseInt(sizes, 10);
    const scale = purpose === 'maskable' ? 0.72 : 0.91;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" viewBox="0 0 40 40">
    <rect width="40" height="40" fill="#111110"/>
    <g transform="translate(20 20) scale(${scale}) translate(-20 -18)">${mark}</g>
  </svg>`;
    assets.set(src, new Resvg(svg).render().asPng());
  }

  const replacements = new Map([
    ['analysis.js', ['/* DETECTORS */', read('analysis/panels.js') + '\n;\n' + read('analysis/dialogues.js')]],
    ['profile.js', ['/* LIBRARY_PROFILE */{}', "JSON.parse(document.getElementById('libraryProfile').textContent)"]],
    ['matches.ts', ['/* MATCH_DATA */ emptyMap', '__PANEL_MATCHES__']],
    ['retry.js', ['/* PAGE_SIZES */null', '__PANEL_SIZES__']],
    ['downloads.js', ['__PANEL_HTTPS_URL__', 'https://panel.lan.example.com/']],
    ['sw.js', ['/* PANEL_ASSETS */[]', JSON.stringify([...assets.keys()])]],
  ]);

  async function bundle(entry) {
    // Write only the six named PWA files. public/library may contain user data.
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'warn',
      // Reatom JSX использует пространства имён on:click, attr:href и svg:svg.
      oxc: { jsx: { runtime: 'classic', pragma: 'jsx.h', pragmaFrag: 'jsx.hf', throwIfNamespace: false } },
      define: { module: 'undefined' },
      plugins: [
        {
          name: 'panel-resources',
          enforce: 'pre',
          transform(code, id) {
            const pair = replacements.get(basename(id));
            if (['offline.js','sw.js'].includes(basename(id))) {
              code = code.replace('/* COVER_PAGES */{}', () => covers);
            }
            if (!pair) return code;
            const [marker, data] = pair;
            if (!code.includes(marker)) throw Error('Missing marker in ' + id + ': ' + marker);
            return code.replaceAll(marker, () => data);
          },
        },
      ],
      build: {
        write: false,
        emptyOutDir: false,
        target: 'es2022',
        minify: true,
        lib: { entry: resolve('src', entry), name: 'Panel', formats: ['iife'] },
      },
    });
    const [{ output }] = Array.isArray(result) ? result : [result];
    if (output.length !== 1 || output[0].type !== 'chunk')
      throw Error('Unexpected bundle output: ' + entry);
    // Keep the large tables byte-identical across the two bundles.
    return output[0].code
      .replace('__PANEL_MATCHES__', () => json(map))
      .replace('__PANEL_SIZES__', () => json(sizes));
  }

  function inject(html, tag, marker, content) {
    const blocks = html.match(new RegExp(`<${tag}\\b[^>]*>[^]*?</${tag}>`, 'gi')) ?? [];
    if (html.split(marker).length !== 2 || !blocks.some((block) => block.includes(marker))) {
      throw new Error(`В src/index.html нужен один маркер ${marker} внутри <${tag}>.`);
    }
    return html.replace(marker, () => content);
  }

  const fonts = [
    { family: 'Oswald', pkg: '@fontsource/oswald', axis: '700', weight: '700' },
    { family: 'Inter', pkg: '@fontsource-variable/inter', axis: 'wght', weight: '100 900' },
  ];
  const faces = [];
  const licenses = [];

  for (const { family, pkg, axis, weight } of fonts) {
    const dir = `node_modules/${pkg}`;
    const ranges = JSON.parse(readFileSync(`${dir}/unicode.json`, 'utf8'));
    const license = readFileSync(`${dir}/LICENSE`, 'utf8');
    // Keep the license text intact and prevent nested or prematurely closed comments.
    if (/<!--|--!?>/.test(license)) throw new Error(`Invalid HTML comment in ${pkg}/LICENSE`);
    licenses.push(`${family}\n${license}`);

    for (const subset of ['cyrillic', 'latin']) {
      if (!ranges[subset]) throw new Error(`Missing ${subset} range for ${family}`);
      const file = `${family.toLowerCase()}-${subset}-${axis}-normal.woff2`;
      const data = readFileSync(`${dir}/files/${file}`, 'base64');
      faces.push(`@font-face {
  font-family: '${family}';
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url("data:font/woff2;base64,${data}") format('woff2');
  unicode-range: ${ranges[subset]};
}`);
    }
  }

  const styled = inject(source, 'style', '/* FONTS */', faces.join('\n')).replace(
    '</style>',
    () => read('arcs/arc-view.css') + '\n</style>',
  );

  const app = await bundle('main.ts');
  const worker = await bundle('worker.ts');
  const configured = styled.replace('id="libraryProfile">{}</script>', () =>
    'id="libraryProfile">' + json(profile) + '</script>');
  const html = inject(configured, 'script', '/* APP */', app.replace(/<\/script/gi, '<\\/script'));
  mkdirSync('public', { recursive: true });
  const shell = `${html}\n<!-- Font licenses\n${licenses.join('\n')}\n-->\n`;
  const hash = createHash('sha256').update(shell).update(worker);
  for (const [file, bytes] of assets) {
    hash.update(bytes);
    writeFileSync('public/' + file, bytes);
  }

  if (!worker.includes('__PANEL_VERSION__')) throw Error('Missing service worker version');
  const builtWorker = worker.replaceAll('__PANEL_VERSION__', hash.digest('hex').slice(0, 16));
  writeFileSync('public/index.html', shell);
  writeFileSync('public/sw.js', builtWorker);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , option, directory] = process.argv;
  if (option && (option !== '--profile' || !directory || process.argv.length !== 4)) {
    throw Error('node build.mjs [--profile <directory>]');
  }
  await buildPanel(directory);
}
