import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSubscriptionModelCatalogCache } from './src/subscription-model-catalog-cache.mjs';

test('a reopened catalogue reads a persisted display snapshot and refreshes it without blocking', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rabi-model-catalog-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'models.json');
  const initial = { id: 'model-1', kind: 'llm', configured: true, name: 'Example', model: 'example',
    provider: 'workbuddy-http', endpoint: 'https://example.test/v2/chat/completions' };
  let time = Date.now();
  const options = { file, canWrite: () => true, now: () => time };
  const list = createSubscriptionModelCatalogCache({ ...options,
    discover: async () => [{ ...initial, privateValue: 'example-only-private-data' }],
  });
  assert.equal((await list())[0].id, initial.id);
  assert.doesNotMatch(await readFile(file, 'utf8'), /example-only-private-data/);

  time += 65_000;
  let calls = 0;
  const release = Promise.withResolvers();
  const readOnly = createSubscriptionModelCatalogCache({ ...options, canWrite: () => false,
    discover: async () => { calls += 1; return release.promise; },
  });
  const saved = await Promise.all([readOnly(), readOnly()]);
  assert.deepEqual(saved.map(rows => rows[0].id), [initial.id, initial.id]);
  assert.equal(calls, 1);
  release.resolve([{ ...initial, id: 'model-2' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await readOnly())[0].id, 'model-2');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).rows[0].id, initial.id);
});
