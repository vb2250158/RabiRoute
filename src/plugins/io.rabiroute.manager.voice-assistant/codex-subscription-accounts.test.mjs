import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { compileApiOperation, readApiOperationInput, validateApiOperationResult } from '../../manager/apiOperationContract.ts';
import { markAuthenticatedConnectionRequest } from '../../manager/connectionRequestAccess.ts';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { accountNote } from './src/codex-account-note.mjs';
import { createVoiceAssistantOperations } from './src/operations.mjs';

test('Codex account HTTP operations manage the private roster and fence an outdated Manager', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rabi-codex-accounts-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dsh = join(home, 'plugins', 'subscriptions');
  const snapshotFile = join(home, 'rabi', 'codex.json');
  await mkdir(dsh, { recursive: true });
  const session = (accountId, emailAddress) => ({
    accountId, emailAddress, expiresAt: Date.now() + 600_000, accessToken: 'fake-token-' + accountId,
  });
  const document = { schemaVersion: 2, providers: { codex: { default: 'alpha', accounts: {
    alpha: { session: session('alpha', 'alpha@example.test') },
    beta: { session: session('beta', 'beta@example.test') },
  } } } };
  const authPath = join(dsh, 'auth.json');
  await writeFile(authPath, JSON.stringify(document));
  const source = () => createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome: home, snapshotFile, assertWritable: () => true,
    protect: value => Buffer.from(value).toString('base64'), unprotect: value => Buffer.from(value, 'base64').toString(),
  });
  const roster = source();
  await roster();
  document.providers.codex.accounts.gamma = { session: session('gamma', 'gamma@example.test') };
  const auth = JSON.stringify(document);
  await writeFile(authPath, auth);
  const services = codexSubscriptionServices({
    importedAccounts: roster,
    discoverModels: async () => [{ id: 'example-model', name: 'Example model' }],
    readQuota: async () => [{ id: 'codex', windows: [] }],
  });
  const identity = { applicationGenerationId: 'generation-a', managerInstanceId: 'manager-a' };
  const operations = createVoiceAssistantOperations({
    codexSubscriptionAccounts: roster.roster,
    codexAccountNote: (id, update) => accountNote(home, id, update),
    updateCodexSubscriptionAccount: async (...args) => {
      const result = await roster.update(...args);
      services.invalidate();
      return result;
    },
  }, fn => fn(), identity).filter(item => item.contract.operationId.includes('codex-subscription-accounts.'));
  const [get, add, remove, readNote, saveNote] = operations.map(compileApiOperation);
  const address = 'http://127.0.0.1/api/model-services/codex-subscription-accounts';
  async function call(operation, suffix = '', body, extra = {}, connection = {}) {
    const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    request.socket = { remoteAddress: '127.0.0.1', ...connection.socket };
    request.headers = {
      host: '127.0.0.1',
      'x-rabiroute-expected-application-generation-id': identity.applicationGenerationId,
      'x-rabiroute-expected-manager-instance-id': identity.managerInstanceId,
      ...(body ? { 'content-type': 'application/json' } : {}), ...extra,
    };
    if (connection.admitted) markAuthenticatedConnectionRequest(request, connection.guard);
    const input = await readApiOperationInput(operation, request, new URL(address + suffix), {});
    const response = await operation.handler(input);
    validateApiOperationResult(operation, response);
    return response;
  }
  const initial = (await call(get)).body.data;
  assert.deepEqual(initial.accounts.map(row => row.username), ['alpha@example.test', 'beta@example.test']);
  assert.deepEqual(initial.available.map(row => row.username), ['gamma@example.test']);
  const [alpha, beta] = initial.accounts.map(row => row.id);
  const suffix = '/' + alpha + '/note';
  const draft = { revision:'0', markdown:'**测试** [链接](https://example.com)' };
  assert.equal((await call(saveNote, suffix, draft)).status, 200);
  assert.equal(await readFile(join(home, 'codex-note-' + alpha + '.md'), 'utf8'), draft.markdown);
  assert.equal((await call(readNote, suffix)).body.data.markdown, draft.markdown);
  assert.equal((await call(readNote, '/' + beta + '/note')).body.data.markdown, '');
  assert.equal((await call(saveNote, suffix, draft)).status, 409);
  assert.equal((await call(readNote, suffix, undefined, {'x-rabiroute-peer-proxy':'1'})).status, 403);
  const self = { remoteAddress: '::ffff:192.0.2.8', localAddress: '192.0.2.8', localPort: 1319 };
  const direct = { socket: self, admitted: true };
  const lan = { host: '192.0.2.8:1319', origin: 'http://192.0.2.8:1319', 'sec-fetch-site': 'same-origin' };
  assert.equal((await call(readNote, suffix, undefined, { host: lan.host }, direct)).body.data.markdown, draft.markdown);
  const other = { ...direct, socket: { ...self, remoteAddress: '192.0.2.9' } };
  const betaNote = '/' + beta + '/note';
  assert.equal((await call(saveNote, betaNote, draft, lan, other)).status, 403);
  assert.equal((await call(saveNote, betaNote, draft, lan, direct)).status, 200);
  assert.equal((await call(readNote, betaNote, undefined, lan, direct)).body.data.markdown, draft.markdown);
  for (const connection of [other, { socket: self }, { ...direct, guard: () => { throw Error('revoked'); } }]) {
    assert.equal((await call(readNote, suffix, undefined, lan, connection)).status, 403);
  }
  for (const extra of [
    { host: 'other.example.test' }, { host: '192.0.2.8:1320' }, { origin: 'http://other.example.test' },
    { 'sec-fetch-site': 'cross-site' }, { 'x-forwarded-for': '192.0.2.8' }, { forwarded: '' },
    { 'x-rabilink-tunnel-local': '1' }, { 'x-rabiroute-relay-proxy': '1' }, { 'x-rabilink-internal-hop': '1' },
  ]) {
    assert.equal((await call(readNote, suffix, undefined, { ...lan, ...extra }, direct)).status, 403);
  }
  const [{ id: gamma }] = initial.available;
  assert.doesNotMatch(JSON.stringify(initial), /fake-token|accountId|refreshToken/);
  assert.equal((await services.list()).length, 2);
  assert.equal((await call(add, '', { id: gamma }, { 'x-rabiroute-expected-manager-instance-id': 'wrong-manager' })).status, 409);
  assert.equal((await call(remove, '/' + alpha, undefined, { origin: 'http://other.example.test' })).status, 403);
  await assert.rejects(call(add, '', { id: gamma, token: 'unexpected' }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  assert.equal((await call(add, '', { id: gamma })).body.data.accounts.length, 3);
  assert.equal((await call(add, '', { id: gamma })).body.data.accounts.length, 3);
  assert.equal((await call(remove, '/' + alpha)).status, 200);
  assert.equal((await call(remove, '/' + alpha)).status, 200);
  assert.deepEqual((await source().roster()).accounts.map(row => row.id), [beta, gamma]);
  assert.deepEqual((await services.quota()).accounts.map(row => row.username), ['beta@example.test', 'gamma@example.test']);
  assert.deepEqual((await services.list()).map(row => row.accountUsername), ['beta@example.test', 'gamma@example.test']);
  assert.equal(await readFile(authPath, 'utf8'), auth);
  await call(remove, '/' + beta);
  await call(remove, '/' + gamma);
  assert.deepEqual(await source()(), [], 'the empty roster survives a restart');
  assert.deepEqual((await call(add, '', { id: alpha })).body.data.accounts.map(row => row.id), [alpha]);
});

test('Codex account removal fences model discovery still running for the removed account', async () => {
  const account = { id: 'example-account', models: [], username: 'alice@example.test' };
  const entered = Promise.withResolvers();
  const discovery = Promise.withResolvers();
  let accounts = [account];
  const service = codexSubscriptionServices({
    importedAccounts: async () => accounts,
    discoverModels: async () => { entered.resolve(); return discovery.promise; },
  });
  const previous = service.list();
  await entered.promise;
  accounts = [];
  service.invalidate();
  assert.deepEqual(await service.list(), []);
  discovery.resolve([{ id: 'removed-model', name: 'Removed model' }]);
  assert.deepEqual(await previous, []);
  assert.deepEqual(await service.list(), []);
});

test('Codex confirmed models survive a cold start and match only the tested account',async t=>{
  const {confirmedModels}=await import('./src/codex-confirmed.mjs');
  const {createHash}=await import('node:crypto');
  const dir=await mkdtemp(join(tmpdir(),'codex-tested-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ids=['a','b','c'].map(c=>c.repeat(64));
  const serviceId=(id,model)=>'codex-sub-'+createHash('sha256').update(id+'\0'+model).digest('hex').slice(0,40);
  confirmedModels(dir).record(ids[0],'alpha');
  const service=codexSubscriptionServices({confirmed:confirmedModels(dir),
    importedAccounts:async()=>ids.map(id=>({id,username:id,models:[]})),
    discoverModels:async()=>[{id:'beta',name:'Beta'}],readQuota:async()=>[]});
  const list=await service.list();
  assert.deepEqual(list.filter(x=>x.model==='alpha').map(x=>x.id),[serviceId(ids[0],'alpha')]);
  const row=await service.batchRow(serviceId(ids[1],'alpha'),'alpha');
  assert.equal(row.accountUsername,ids[1]);
  await assert.rejects(service.batchRow(serviceId(ids[1],'beta'),'alpha'));
  await assert.rejects(service.batchRow(serviceId(ids[1],'not-listed'),'not-listed'));
  const result=await service.quota();
  assert.deepEqual(result.accounts.map(a=>a.confirmedModels),[['alpha'],undefined,undefined]);
});
