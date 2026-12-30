import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openSettingsStore } from '../../../apps/desktop-assistant/src/settings-store.mjs';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createModelServiceTransfer } from './src/model-service-transfer.mjs';
import { createVoiceAssistantOperations } from './src/operations.mjs';

const allow = () => true;

test('an independent Ark grant is never required or included when sharing an approved speech key', async t=>{
  const {owner,models}=await pc(t);
  const apiKey=randomUUID(), arkApiKey=randomUUID();
  await models.save({kind:'provider',provider:'volcengine',name:'火山引擎',apiKey,arkApiKey});
  const speech=kind=>kind==='asr'||kind==='tts';
  const [item]=await owner.transferableServices('asr',speech);
  assert.equal(item.provider,'volcengine');
  const received=await owner.prepareModelTransfer('asr',item.id,speech);
  assert.equal(received.service.apiKey,apiKey);
  assert.equal(JSON.stringify(received).includes(arkApiKey),false);
  await assert.rejects(owner.prepareModelTransfer('asr',item.id,kind=>kind==='asr'),/TRANSFER_CHANGED/);
});
const mobile = { mobile: true };
const compatible = { kind: 'llm', provider: 'compatible' };
const openCode = { ...compatible, name: 'OpenCode API', model: 'go-test',
  endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions' };
const miniMax = { ...compatible, name: 'MiniMax API', model: 'MiniMax-M4',
  endpoint: 'https://minimax.example.test/v1/chat/completions' };

async function pc(t, names = []) {
  const home = await mkdtemp(join(tmpdir(), 'model-selection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dsh = join(home, 'plugins', 'subscriptions');
  await mkdir(dsh, { recursive: true });
  const accounts = Object.fromEntries(names.map(name => [name, {
    accountId: name, emailAddress: name + '@example.test', accessToken: 'fake-' + name, expiresAt: Date.now() + 600_000,
  }]));
  await writeFile(join(dsh, 'auth.json'), JSON.stringify({ codex: { accounts } }));
  const vault = new Map();
  const fixture = {
    protect(value) { const ref = 'ref-' + vault.size; vault.set(ref, value); return ref; },
    unprotect: ref => vault.get(ref),
  };
  const read = createDshSubscriptionAccountSource({ provider: 'codex', manage: true, dshHome: home,
    snapshotFile: join(home, 'owned.json'), assertWritable: allow, ...fixture });
  const service = codexSubscriptionServices({ importedAccounts: read,
    discoverModels: async () => [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }] });
  const store = await openSettingsStore(join(home, 'settings'), fixture);
  let fallbackReads = 0, login = 'fake-opencode';
  const owner = createModelServiceTransfer({
    connectionSettings: async () => store, assertWritable: allow, withModelSelection: fn => fn(),
    subscriptions: [{ provider: 'codex-subscription', name: 'Codex API', accounts: read,
      catalog: service.displayList, belongsTo: service.belongsTo, invalidate: service.invalidate }],
    openCodeKey() { fallbackReads++; return login; },
  });
  return { owner, read, service, models: store.modelServices, fallbackReads: () => fallbackReads, switchLogin(value) { login = value; } };
}

test('Codex requires access to the entire selected account and imports only that account', async t => {
  const source = await pc(t, ['alpha', 'beta']);
  const target = await pc(t, ['kept']);
  assert.equal((await target.service.list()).length, 2);
  const list = await source.owner.transferableServices('llm', allow);
  assert.equal(list.length, 2);
  assert.doesNotMatch(JSON.stringify(list), /alpha|beta|fake-|accessToken|refreshToken|endpoint/);
  const selected = list.find(row => row.model.startsWith('be…'));
  const blocked = (await source.service.list()).find(row => row.accountUsername === 'beta@example.test' && row.model === 'second');
  const reduced = (kind, model) => kind === 'llm' && model !== 'api:' + blocked.id;
  assert.deepEqual(await source.owner.transferableServices('llm', reduced), list.filter(row => row !== selected));
  await assert.rejects(source.owner.prepareModelTransfer('llm', selected.id, reduced), /TRANSFER_CHANGED/);
  const payload = await source.owner.prepareModelTransfer('llm', selected.id, allow);
  assert.equal(payload.account.accountId, 'beta');
  assert.deepEqual(payload.account.models.map(row => row.id), ['first', 'second']);
  await assert.rejects(target.owner.receiveModelTransfer('llm', list[0].id, payload, allow), /TRANSFER_CHANGED/);
  assert.deepEqual(await target.owner.receiveModelTransfer('llm', selected.id, payload, allow), { imported: 1 });
  assert.deepEqual(await target.owner.receiveModelTransfer('llm', selected.id, payload, allow), { imported: 0 });
  assert.deepEqual((await target.read()).map(row => row.accountId), ['kept', 'beta']);
  assert.equal((await target.service.list()).length, 4);
});

test('OpenCode and MiniMax keep pre-existing destination keys and reject a changed source', async t => {
  const source = await pc(t);
  const target = await pc(t);
  await source.models.save(openCode);
  const original = await source.models.save({ ...miniMax, apiKey: 'fake-source' });
  const kept = await target.models.save({ ...miniMax, apiKey: 'fake-kept' });
  const existingIds = new Set(target.models.list().map(row => row.id));
  const list = await source.owner.transferableServices('llm', allow);
  assert.equal(list.length, 2);
  assert.doesNotMatch(JSON.stringify(list), /fake-|https:|apiKey/);
  for (const { id } of list) {
    await assert.rejects(source.owner.prepareModelTransfer('llm', id, () => false), /TRANSFER_CHANGED/);
    const payload = await source.owner.prepareModelTransfer('llm', id, allow);
    assert.equal(Object.hasOwn(payload.service, 'id'), false);
    assert.deepEqual(await target.owner.receiveModelTransfer('llm', id, payload, allow), { imported: 1 });
    assert.deepEqual(await target.owner.receiveModelTransfer('llm', id, payload, allow), { imported: 0 });
  }
  assert.equal(await target.models.resolve(kept.id), 'fake-kept');
  const added = target.models.list().filter(row => !existingIds.has(row.id));
  assert.equal(added.length, 2);
  for (const row of added) assert.equal(await target.models.resolve(row.id), row.name === miniMax.name ? 'fake-source' : 'fake-opencode');
  await source.models.save({ ...miniMax, id: original.id, apiKey: 'fake-rotated' });
  const previous = list.find(row => row.name === miniMax.name);
  await assert.rejects(source.owner.prepareModelTransfer('llm', previous.id, allow), /TRANSFER_CHANGED/);
});

test('phone selection excludes account sessions and local OpenCode login even with a valid desktop selection', async t => {
  const source = await pc(t, ['alpha']);
  await source.models.save(openCode);
  await source.models.save({ ...miniMax, apiKey: 'fake-compatible' });
  const list = await source.owner.transferableServices('llm', allow);
  assert.equal(list.length, 3);
  const before = source.fallbackReads();
  assert.deepEqual(await source.owner.transferableServices('llm', allow, mobile), list.filter(row => row.name === miniMax.name));
  for (const row of list.filter(row => row.name !== miniMax.name)) {
    await assert.rejects(source.owner.prepareModelTransfer('llm', row.id, allow, mobile), /TRANSFER_CHANGED/);
  }
  assert.equal(source.fallbackReads(), before);
  await assert.rejects(source.owner.transferableServices('tts', allow, mobile), /ACCESS_DENIED/);
  const routes = createVoiceAssistantOperations(source.owner, fn => fn(), {}, () => allow, {})
    .filter(item => item.contract.operationId.startsWith('manager.model-services.transfer.mobile.'));
  assert.deepEqual(routes.map(route => route.contract.exposure), ['internal', 'internal']);
});

test('OpenCode rejects a stale selection after changing the local account', async t => {
  const source = await pc(t);
  await source.models.save(openCode);
  const [first] = await source.owner.transferableServices('llm', allow);
  source.switchLogin('second-fixture');
  await assert.rejects(source.owner.prepareModelTransfer('llm', first.id, allow), /TRANSFER_CHANGED/);
  const [next] = await source.owner.transferableServices('llm', allow);
  assert.notEqual(next.id, first.id);
  assert.equal((await source.owner.prepareModelTransfer('llm', next.id, allow)).service.apiKey, 'second-fixture');
});

test('one API keeps its manual catalog across a PC transfer, and selection is bound to catalog changes', async t => {
  const source = await pc(t);
  const target = await pc(t);
  const models = [{kind:'image',model:'draw'}, {kind:'video',model:'video'}, {kind:'tts',model:'speech'}];
  const saved = await source.models.save({...miniMax, models, apiKey:'fake-source'});
  const [item] = await source.owner.transferableServices('all', (kind,id) => kind === 'llm' && id === 'api:' + saved.id);
  assert.equal(item.kind, 'llm');
  assert.doesNotMatch(JSON.stringify(item), /fake-source|draw|video|speech/);
  const payload = await source.owner.prepareModelTransfer(item.kind, item.id, allow);
  assert.deepEqual(await target.owner.receiveModelTransfer(item.kind, item.id, payload, allow), {imported:1});
  assert.deepEqual(target.models.list().find(row => row.name === miniMax.name).models, models);
  assert.deepEqual(await target.owner.receiveModelTransfer(item.kind, item.id, payload, allow), {imported:0});
  await source.models.save({...miniMax, id:saved.id, models:[]});
  await assert.rejects(source.owner.prepareModelTransfer(item.kind,item.id,allow), /TRANSFER_CHANGED/);
});
