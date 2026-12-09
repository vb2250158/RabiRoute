import assert from 'node:assert/strict';
import test from 'node:test';
import { readCatalogWithin } from './src/catalog-discovery-window.mjs';
import { createOpenCodeGoCatalog } from './src/opencode-go.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';

test('a timed out catalog source preserves its snapshot without delaying other providers indefinitely', async () => {
  const blocked = Promise.withResolvers();
  const signals = [];
  const [ready, previous] = await Promise.all([
    readCatalogWithin(async () => ['fresh model'], () => assert.fail('Unexpected fallback'), { timeoutMs: 25 }),
    readCatalogWithin(() => blocked.promise, () => ['last model'], { timeoutMs: 25, onTimeout: () => signals.push('timed out') }),
  ]);
  assert.deepEqual(ready, ['fresh model']);
  assert.deepEqual(previous, ['last model']);
  assert.deepEqual(signals, ['timed out']);
  blocked.reject(new Error('late error'));
  await new Promise(resolve => setImmediate(resolve));
});

test('OpenCode shows its configured model while one shared discovery is pending', async () => {
  const key = Promise.withResolvers();
  let reads = 0;
  const catalog = createOpenCodeGoCatalog({ fetcher: async () =>
    Response.json({ data: [{ id: 'discovered', type: 'chat' }] }) });
  const row = { id: 'connection-a', name: 'OpenCode', model: 'configured', provider: 'compatible' };
  const resolveKey = () => { reads++; return key.promise; };
  const [first, second] = await Promise.all([
    catalog.models(row, resolveKey, { timeoutMs: 25 }),
    catalog.models(row, resolveKey, { timeoutMs: 25 }),
  ]);
  assert.deepEqual(first.map(model => model.model), ['configured']);
  assert.deepEqual(second, first);
  assert.equal(reads, 1);
  key.resolve('fixture-key');
  assert.deepEqual((await catalog.models(row, resolveKey)).map(model => model.model), ['configured', 'discovered']);
});

test('a bounded Codex read cannot restore old models after the accounts are changed', async () => {
  let accounts = [{ id: 'old', models: [{ id: 'old-model', name: 'Old' }], accessToken: 'fixture', username: 'old@example.test' }];
  const blocked = Promise.withResolvers();
  let discoverModels = async () => [];
  const services = codexSubscriptionServices({ importedAccounts: async () => accounts, discoverModels: (...args) => discoverModels(...args) });
  assert.equal((await services.list())[0].model, 'old-model');
  accounts = [{ id: 'new', models: [{ id: 'new-model', name: 'New' }], accessToken: 'fixture', username: 'new@example.test' }];
  services.invalidate();
  discoverModels = () => blocked.promise;
  const lookup = () => services.list();
  assert.deepEqual(await readCatalogWithin(lookup, services.displaySnapshot, { timeoutMs: 25 }), []);
  blocked.resolve([]);
  assert.deepEqual((await lookup()).map(row => row.model), ['new-model']);
});
