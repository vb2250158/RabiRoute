import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSettingsStore } from '../../../apps/desktop-assistant/src/settings-store.mjs';
import { validateModelService, serviceSettings } from '../../../apps/desktop-assistant/src/model-services.mjs';
import { compileApiContract } from '../../manager/apiOperationContract.ts';
import { createVoiceAssistantOperations } from './src/operations.mjs';

const base = { kind: 'llm', provider: 'compatible', endpoint: 'https://models.example.test/v1/chat/completions',
  name: 'Studio', model: 'chat-default' };
const models = ['llm', 'image', 'video', 'tts', 'asr', 'speaker'].map(kind => ({ kind, model: 'shared-id', modelLabel: kind + ' model' }));
const identity = { applicationGenerationId: 'app', managerInstanceId: 'manager' };
const request = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8000',
  'x-rabiroute-expected-application-generation-id': 'app', 'x-rabiroute-expected-manager-instance-id': 'manager' } };
const operations = (owner, sharing) => createVoiceAssistantOperations(owner, run => run(), identity, sharing);
const open = dir => openSettingsStore(dir, {
  protect: value => Buffer.from(value).toString('base64'),
  unprotect: value => Buffer.from(value, 'base64').toString(),
});

test('one saved API keeps a default chat model, six typed entries and a single isolated key across cold reads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rabi-manual-catalog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const read = () => readFile(join(directory, 'settings.json'), 'utf8');
  const { modelServices } = await open(directory);
  const input = { ...base, apiKey: randomUUID(), models: [
    { kind: 'llm', model: ' shared-id ' }, ...models, { kind: 'image', model: 'shared-id', modelLabel: 'duplicate' },
  ] };
  const save = operations({ saveModelService: modelServices.save }).find(op => op.contract.operationId === 'manager.model-services.api-models.save');
  const reply = await save.handler({ request, body: input });
  assert.equal(reply.status, 200);
  const row = reply.body.data;
  assert.deepEqual(row.models, models);
  assert.deepEqual(serviceSettings(row), { llmProvider: 'compatible', llmEndpoint: base.endpoint, llmModel: base.model });
  assert.equal(row.configured, true);
  const bytes = await read();
  assert.equal(Object.keys(JSON.parse(bytes).encrypted).length, 1);
  assert.equal((bytes + JSON.stringify(reply)).includes(input.apiKey), false);
  row.models[0].model = 'mutated-save';
  modelServices.list().find(item => item.id === row.id).models[0].model = 'mutated-list';
  modelServices.get(row.id).models.pop();
  assert.deepEqual(modelServices.describe(row.id).models, models);
  const reopened = (await open(directory)).modelServices;
  assert.deepEqual(reopened.getSaved(row.id).models, models);
  assert.equal(await reopened.resolve(row.id), input.apiKey);
  assert.equal(await read(), bytes);
  const edited = await reopened.save({ ...base, id: row.id, name: 'Renamed' });
  assert.deepEqual(edited.models, models);
  assert.equal(await reopened.resolve(row.id), input.apiKey);
  const other = await reopened.save({ ...base, name: 'Other' });
  assert.equal(other.models, undefined);
  assert.equal(await reopened.resolve(other.id), undefined);
  await reopened.save({ ...base, id: row.id, models: [] });
  const final = (await open(directory)).modelServices;
  assert.deepEqual(final.get(row.id).models, []);
  assert.equal(await final.resolve(row.id), input.apiKey);
  assert.equal(final.get(other.id).models, undefined);
});

test('catalog validation rejects unsupported kinds, nested secrets and missing defaults without modifying saved data', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rabi-catalog-invalid-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { modelServices } = await open(directory);
  const saved = await modelServices.save({ ...base, models });
  const bytes = await readFile(join(directory, 'settings.json'), 'utf8');
  const invalid = [null, {}, [null], [{ kind: 'search', model: 'unsupported' }], [{ kind: 'image', model: ' ' }],
    [{ kind: 'image', model: 'bad\nmodel' }], [{ ...models[0], apiKey: 'forbidden' }],
    [{ ...models[0], endpoint: 'https://other.example.test' }], [{ ...models[0], modelLabel: null }],
    [{ ...models[0], modelLabel: 'a'.repeat(257) }], Array(257).fill(models[0])];
  for (const entries of invalid) {
    await assert.rejects(modelServices.save({ ...base, id: saved.id, models: entries }), /MODEL_SERVICE_INVALID/);
  }
  assert.throws(() => validateModelService({ ...base, models, model: '' }, 'id'), /MODEL_SERVICE_INVALID/);
  assert.throws(() => validateModelService({ ...base, kind: 'image', provider: 'http-api', models }, 'id'), /MODEL_SERVICE_INVALID/);
  assert.equal(await readFile(join(directory, 'settings.json'), 'utf8'), bytes);
});

test('the save contract accepts up to 256 typed models and protects the nested shape', () => {
  const save = operations({}).find(op => op.contract.operationId === 'manager.model-services.api-models.save');
  const compiled = compileApiContract(save);
  const data = { ...base, models: Array.from({ length: 256 }, (_, index) =>
    ({ kind: 'image', model: 'model-' + index, modelLabel: '图'.repeat(256) })) };
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= compiled.contract.request.body.maxBytes);
  assert.ok(compiled.bodyValidator(data));
  assert.equal(validateModelService(data, 'test').models.length, 256);
  assert.equal(compiled.bodyValidator({ ...base, models: [...data.models, models[0]] }), false);
  assert.equal(compiled.bodyValidator({ ...base, models: [{ ...models[0], token: 'forbidden' }] }), false);
});

test('calling a child model also rechecks its parent sharing policy before returning output', async () => {
  const permissions = new Set(['api:child']);
  let invoked = 0;
  const owner = {
    async chatModelServiceRevision() { return 'rev'; },
    async generateModelServiceText({ id }, signal, authorize) {
      authorize(id === 'child' ? 'parent' : id);
      invoked++;
      if (id === 'child') permissions.delete('api:parent');
      return 'response';
    },
  };
  const generate = operations(owner, () => (kind, id) => kind === 'llm' && permissions.has(id))
    .find(op => op.contract.pathTemplate.endsWith('/generate-text'));
  const run = id => generate.handler({ request, body: { id, input: 'hello' } });
  assert.equal((await run('child')).status, 403);
  assert.equal(invoked, 0);
  permissions.add('api:parent');
  assert.equal((await run('child')).status, 403);
  assert.equal(invoked, 1);
  permissions.add('api:parent');
  assert.equal((await run('parent')).status, 200);
});
