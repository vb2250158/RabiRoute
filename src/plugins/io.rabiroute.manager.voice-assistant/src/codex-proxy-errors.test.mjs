import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexFailure } from './codex-authorization.mjs';
import { codexSubscriptionServices } from './codex-subscription-services.mjs';
import { createDshSubscriptionAccountSource } from './dsh-subscription-import.mjs';
import { createVoiceAssistantOperations } from './operations.mjs';
import { createQuotaSnapshots } from './quota-snapshots.mjs';
import { createSubscriptionLogin } from './subscription-login.mjs';

const rejected = () => Object.assign(Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED'), { status: 401 });
const quota = [{ id: 'regular', windows: [{ remainingPercent: 70 }] }];

test('cold discovery isolates blocked accounts and clears the failure on recovery or removal', async () => {
  const importedAccounts = async () => accounts;
  let accounts = ['one', 'two'].map(id => ({ id, models: [], username: id }));
  const blocked = new Set();
  const service = codexSubscriptionServices({
    importedAccounts,
    discoverModels: async ({ id }) => {
      if (blocked.has(id)) throw codexFailure('proxy_required');
      return [{ id: 'fixture', name: 'Sample' }];
    },
  });
  const [one, two] = await service.list();
  blocked.add('one');
  service.invalidate();
  assert.deepEqual(await service.list(), [two]);
  assert.deepEqual(await service.get(two.id), two);
  const failure = { message: 'MODEL_SERVICE_CODEX_PROXY_REQUIRED' };
  await assert.rejects(service.get(one.id), failure);
  await assert.rejects(service.batchRow(one.id, one.model), failure);
  assert.throws(() => service.checkBatchProxy({ ids: [one.id], model: one.model }), failure);
  blocked.add('two');
  service.invalidate();
  assert.deepEqual(await service.displayList(), []);
  await assert.rejects(service.search(one.id, 'query'), failure);
  await assert.rejects(service.generate(two.id, 'input', []), failure);
  blocked.clear();
  service.invalidate();
  assert.deepEqual(await service.get(one.id), one);
  accounts = [];
  service.invalidate();
  assert.equal(await service.get(one.id), undefined);
});

test('proxy failure while renewing a rejected grant preserves credentials and stale quota', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rabi-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let attempts = 0, rejectedGrant = false;
  const options = {
    provider: 'codex', manage: true, dshHome: dir, codexHome: dir, snapshotFile: join(dir, 'vault'),
    protect: value => value, unprotect: value => value, assertWritable: () => true,
    refresh: async () => { attempts++; throw Error('MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE'); },
  };
  const source = createDshSubscriptionAccountSource(options);
  await source.saveLogin({ accountId: 'workspace', username: 'sample@example.invalid', accessToken: 'fixture',
    refreshToken: 'fixture-refresh', expiresAt: Date.now() + 300_000 }, () => {});
  const service = codexSubscriptionServices({
    importedAccounts: source, snapshots: createQuotaSnapshots(),
    discoverModels: async () => [{ id: 'sample', name: 'Sample' }],
    readQuota: async () => { if (rejectedGrant) throw rejected(); return quota; },
  });
  const [model] = await service.list();
  const read = async preview => (await service.quota(undefined, preview)).accounts[0];
  assert.deepEqual((await read()).buckets, quota);
  rejectedGrant = true;
  for (const preview of [false, true, false]) {
    const row = await read(preview);
    assert.equal(row.quotaIssue, 'proxy_unavailable');
    assert.ok(row.stale && !row.authorizationRequired);
    assert.deepEqual(row.buckets, quota);
  }
  await assert.rejects(service.batchRow(model.id, model.model), { message: 'MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE' });
  service.invalidate();
  await assert.rejects(service.get(model.id), { message: 'MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE' });
  assert.equal(attempts, 1);
  assert.equal((await createDshSubscriptionAccountSource(options)())[0].refreshToken, 'fixture-refresh');
  rejectedGrant = false;
  const later = Date.now() + 61_000;
  t.mock.method(Date, 'now', () => later);
  assert.equal((await read()).quotaIssue, undefined);
  assert.equal((await service.get(model.id)).id, model.id);
});

for (const issue of ['proxy_required', 'proxy_unavailable']) {
  const message = 'MODEL_SERVICE_CODEX_' + issue.toUpperCase();
  test(issue + ' never triggers token rotation or a sign-in prompt, including on retry', async () => {
    for (const retry of [false, true]) {
      let calls = 0, rotations = 0;
      const importedAccounts = async () => [{ id: 'fixture', username: 'sample@example.invalid' }];
      importedAccounts.renewRejected = async account => { rotations++; return account; };
      const service = codexSubscriptionServices({
        importedAccounts,
        readQuota: async () => {
          calls++;
          if (retry && calls === 1) throw rejected();
          throw Object.assign(Error(message), { status: 401 });
        },
      });
      const [row] = (await service.quota()).accounts;
      assert.ok(row.unavailable && !row.authorizationRequired);
      assert.equal(row.quotaIssue, issue);
      assert.equal(rotations, Number(retry));
      assert.equal(calls, 1 + Number(retry));
    }
  });

  test(issue + ' reaches model, login and batch callers without exposing transport details', async t => {
    const fail = () => { throw Object.assign(codexFailure(issue), { cause: Error('private proxy detail') }); };
    const login = createSubscriptionLogin({ signal: new AbortController().signal, drivers: { codex: {
      start: async ({ mode }) => mode === 'device' ? { completion: Promise.resolve().then(fail) } : fail(),
    } } });
    t.after(() => login.close());
    const id = 'codex-sub-' + 'a'.repeat(40);
    const model = 'fixture';
    const owner = {
      subscriptionLogin: login.update, codexSubscriptionQuota: fail, codexDesktopAccount: fail,
      searchModelService: fail, generateModelServiceText: fail, chatModelServiceRevision: () => 'revision',
      sharedModelServices: () => ({ services: [{ id, model, provider: 'codex-subscription', callable: true, invocation: 'generate-text' }] }),
    };
    const identity = { applicationGenerationId: 'test', managerInstanceId: 'test' };
    const operations = createVoiceAssistantOperations(owner, execute => execute(), identity, () => () => true);
    const request = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8000',
      'x-rabiroute-expected-application-generation-id': 'test', 'x-rabiroute-expected-manager-instance-id': 'test' } };
    const operation = action => operations.find(item => item.contract.operationId === 'manager.model-services.' + action);
    const invoke = (action, body, path) => operation(action).handler({ request, body, path });
    const startLogin = { action: 'start', provider: 'codex' };
    const loginId = (await invoke('subscription-login.update', { ...startLogin, mode: 'device' })).body.data.loginId;
    for (const [action, body] of [
      ['generate-text', { id, input: 'hello' }], ['search', { id, query: 'hello' }],
      ['codex-subscription-quota.read'], ['codex-desktop-account.switch', { id }],
      ['subscription-login.update', startLogin], ['subscription-login.update', { action: 'poll', provider: 'codex', loginId }],
    ]) {
      const result = await invoke(action, body);
      assert.equal(result.status, 503, action);
      assert.deepEqual(result.body, { code: -1, message }, action);
    }
    const input = operation('codex-batch.start').contract.request.body.schema.properties.input.const;
    const batch = { id: 'fixture', ids: [id], model, input, reasoningEffort: 'low' };
    assert.equal((await invoke('codex-batch.start', batch)).status, 200);
    const events = await invoke('codex-batch.events', undefined, { id: batch.id });
    const rows = [];
    for await (const { data } of events.stream.frames) if (data.state === 'error') rows.push(data.code);
    assert.deepEqual(rows, [message]);
    owner.sharedModelServices = () => ({ services: [] });
    owner.checkCodexBatchProxy = fail;
    const blocked = await invoke('codex-batch.start', { ...batch, id: 'blocked' });
    assert.equal(blocked.status, 503);
    assert.deepEqual(blocked.body, { code: -1, message });
  });
}
