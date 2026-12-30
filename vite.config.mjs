import { resolve, sep } from 'node:path';
import { defineConfig } from 'vite';
import { buildPanel } from './build.mjs';

// Serve the same inline scripts and classic worker used by Android. Vite's
// HTML watcher reloads the tab after a successful rebuild.
export default defineConfig(({ isPreview }) => ({
  root: isPreview ? '.' : 'public',
  publicDir: false,
  appType: 'mpa',
  server: {
    host: '127.0.0.1',
    fs: { allow: [resolve('public')] },
    watch: { ignored: ['**/public/library/**'] },
  },
  preview: { host: '127.0.0.1' },
  build: { outDir: isPreview ? 'public' : 'dist', emptyOutDir: false },
  optimizeDeps: { noDiscovery: true },
  plugins: [
    {
      name: 'panel-dev',
      async configureServer(server) {
        await buildPanel();
        const inputs = [resolve('src'), resolve('sync/client.js'), resolve('translation/reading-order.js')];
        server.watcher.add(inputs);
        let pending = Promise.resolve();
        server.watcher.on('change', (file) => {
          const path = resolve(file);
          if (!inputs.includes(path) && !path.startsWith(inputs[0] + sep)) return;
          pending = pending.then(buildPanel).catch((error) => {
            server.config.logger.error(error.stack);
          });
        });
      },
    },
  ],
}));
