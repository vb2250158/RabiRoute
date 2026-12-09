import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createModelCatalogSnapshots } from './src/model-catalog-snapshots.mjs';
import { createOpenCodeGoCatalog } from './src/opencode-go.mjs';

async function fileFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'rabi-provider-models-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'provider-models.json');
}

test('atomic catalogue snapshots merge providers, filter fields, and reject changed scopes and expired rows', async t => {
  const file = await fileFixture(t);
  let time = Date.now();
  const options = { file, now: () => time, canWrite: () => true };
  const cache = createModelCatalogSnapshots(options);
  await Promise.all([
    cache.write('opencode:private-id', 'first-revision', [{ id: 'one', label: 'Model One', token: 'private-value' }]),
    cache.write('codex:private-id', 'other-revision', [{ id: 'two', label: 'Model Two' }]),
  ]);
  assert.doesNotMatch(await readFile(file, 'utf8'), /private-id|first-revision|other-revision|private-value/);
  const restored = createModelCatalogSnapshots(options);
  assert.deepEqual((await restored.read('opencode:private-id', 'first-revision')).models, [{ id: 'one', label: 'Model One' }]);
  assert.equal((await restored.read('codex:private-id', 'other-revision')).models[0].id, 'two');
  assert.equal(await restored.read('opencode:private-id', 'replacement-key'), undefined);
  await restored.write('opencode:private-id', 'replacement-key', [{ id: 'late', label: 'Late' }], () => false);
  assert.equal(await restored.read('opencode:private-id', 'replacement-key'), undefined);
  time += 6 * 60 * 60_000;
  assert.equal(await restored.read('codex:private-id', 'other-revision'), undefined);
});

test('OpenCode restarts with its own saved model list and rejects models from a replaced Key', async t => {
  const file = await fileFixture(t);
  const snapshots = () => createModelCatalogSnapshots({ file, canWrite: () => true });
  const row = { id: 'test-connection', model: 'configured', name: 'Example', kind: 'llm', provider: 'compatible', configured: true };
  const resolve = async () => 'opencode-test-secret';
  const original = createOpenCodeGoCatalog({ snapshots: snapshots(), fetcher: async () => Response.json({ data: [{ id: 'extra', name: 'Extra', type: 'chat' }] }) });
  assert.deepEqual((await original.models(row, resolve, {}, 'original-key')).map(model => model.model), ['configured', 'extra']);
  const pending = Promise.withResolvers();
  let calls = 0;
  const reopened = createOpenCodeGoCatalog({ snapshots: snapshots(), fetcher: () => { calls++; return pending.promise; } });
  const warm = await Promise.all([reopened.models(row, resolve, {}, 'original-key'), reopened.models(row, resolve, {}, 'original-key')]);
  assert.ok(warm.every(models => models.some(model => model.model === 'extra')));
  assert.equal(calls, 1);
  assert.deepEqual((await reopened.models(row, resolve, { timeoutMs: 2 }, 'new-key')).map(model => model.model), ['configured']);
  pending.resolve(new Response(null, { status: 403 }));
  await reopened.models(row, resolve, undefined, 'new-key');
  assert.equal(await snapshots().read('opencode:'+row.id, 'original-key'), undefined);
});

test('Codex restores model metadata only for selected local accounts and refreshes once', async t => {
  const file = await fileFixture(t);
  const snapshots = () => createModelCatalogSnapshots({ file, canWrite: () => true });
  const account = { id: 'owned', accountId: 'account', username: 'private@example.test', accessToken: 'private-token', models: [] };
  let selected = [account];
  const accounts = Object.assign(async () => selected, { catalogAccounts: async () => selected });
  const options = { importedAccounts: accounts };
  const original = codexSubscriptionServices({ ...options, catalogSnapshots: snapshots(), discoverModels: async () => [{ id: 'cached-model', name: 'Cached model' }] });
  assert.equal((await original.list())[0].model, 'cached-model');
  assert.doesNotMatch(await readFile(file, 'utf8'), /private@example|private-token|"owned"/);
  const pending = Promise.withResolvers();
  let calls = 0;
  const reopened = codexSubscriptionServices({ ...options, catalogSnapshots: snapshots(), discoverModels: () => { calls++; return pending.promise; } });
  const [one, two] = await Promise.all([reopened.displayList(), reopened.displayList()]);
  assert.equal(one[0].accountUsername, account.username);
  assert.deepEqual(one, two);
  assert.equal(calls, 1);
  selected = [];
  reopened.invalidate();
  pending.resolve([]);
  assert.deepEqual(await reopened.displayList(), []);
});
