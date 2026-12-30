const assert = require('node:assert/strict');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { scriptSource } = require('../../tools/script-source.cjs');

test('TypeScript в VM использует привязки теста и общую область видимости', async () => {
  const source = scriptSource('../test/helpers/fixtures/script-source');
  const result = runInNewContext(source + "\n;label({ name: prefix + 'a/b' })", {
    basename: (value) => value.toUpperCase(),
  });
  assert.equal(typeof result.then, 'function');
  assert.equal(await result, 'test/TEST/A/B');
});
