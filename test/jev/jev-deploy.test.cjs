const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

const source = path => readFileSync(join(__dirname,'..','..',path),'utf8');

test('Panel release mounts Jev code read-only and keeps both keys out of the bundle', () => {
  const stage = source('tools/publish-panel-rpi.ps1').split('Push-Location')[0];
  const compose = source('deploy/compose.rpi.yaml');
  for (const file of [
    'sync/reviewed.cjs','sync/analysis.cjs','sync/preparation.cjs','sync/jev.cjs','sync/jev-geometry.cjs',
    'sync/jev-review.cjs','sync/jev-layout.cjs','sync/jev-layout.py','src/analysis/panels.js',
  ]) {
    assert.ok(source(file).length);
    assert.ok(stage.includes("'" + file + "'"));
    assert.ok(compose.includes('../'+file+':/app/'+file.split('/').at(-1)+':ro'));
  }
  assert.doesNotMatch(stage,/\.key|\.secrets|\.panel-stage/);
  assert.match(compose,/JEV_API_KEY_FILE: \/run\/panel-secrets\/jev\.key/);
  assert.match(compose,/JEV_MONTHLY_USD: "5"/);
  assert.match(source('rpi.toml'),/files = \["\.secrets\/deepl\.key"\]\s+file_mode = "0640"\s+groups = \["panel-jev"\]/);
});

test('translation image and release include the shared reading order and its adapter', () => {
  const stage = source('tools/publish-panel-rpi.ps1').split('Push-Location')[0];
  const docker = source('translation/Dockerfile');
  const allowed = source('translation/.dockerignore').split(/\r?\n/);
  for (const file of ['order.cjs', 'reading-order.js']) {
    assert.ok(source('translation/' + file).length);
    assert.ok(stage.includes("'translation/" + file + "'"));
    assert.ok(allowed.includes('!' + file));
    assert.ok(docker.split(/\r?\n/).some((line) =>
      line.startsWith('COPY ') && line.endsWith(' /app/translation/') && line.split(' ').includes(file)
    ));
  }
});

test('legacy Compose mounts the same preparation and translation modules as staging', () => {
  const compose = source('deploy/compose.yaml');
  const api = source('tools/deploy_sync.py').match(/API_FILES = \(([^)]+)\)/)[1];
  const files = [...api.matchAll(/"sync\/([^"]+)"/g)].map(match=>match[1]);
  assert.ok(files.includes('preparation.cjs'));
  assert.ok(files.includes('translation.cjs'));
  for (const file of files) {
    assert.ok(source('sync/'+file).length);
    assert.ok(compose.includes('./sync/'+file+':/app/'+file+':ro'));
  }
});

test('Jev proxy uses the same restricted hosts with a separate read timeout', () => {
  const nginx = source('deploy/default.conf');
  const route = nginx.split('location = /api/jev/panels {')[1];
  assert.ok(route.includes('if ($panel_sync_host = 0) { return 403; }'));
  assert.ok(route.includes('proxy_read_timeout 30s;'));
  assert.ok(route.includes('proxy_pass http://$panel_backend;'));
  assert.ok(nginx.includes('proxy_read_timeout 8s;'));
});
