import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { compileApiOperation, readApiOperationInput, validateApiOperationResult } from '../../manager/apiOperationContract.ts';
import { subscriptionLoginOperations } from './src/subscription-login-operations.mjs';

const identity = { applicationGenerationId: 'generation', managerInstanceId: 'manager' };
const generation = 'x-rabiroute-expected-application-generation-id';
const manager = 'x-rabiroute-expected-manager-instance-id';
const currentId = 'a'.repeat(64), currentRevision = 'b'.repeat(64);
const first = 'c'.repeat(64), second = 'd'.repeat(64);
const update = {
  expectedRevision: '0', enabled: true, targetIds: [second, first], order: [second, currentId, first],
  expectedCurrentId: currentId, expectedCurrentRevision: currentRevision, resume: true, confirmRestart: true,
};

function fixture(onChange) {
  const writes = [];
  let state = { revision: '0', enabled: false, currentId, currentRevision, targetIds: [], order: [] };
  const owner = {
    async codexDesktopAutoSwitch(change, guard) {
      if (!change) return state;
      onChange?.();
      guard();
      if (change.expectedRevision !== state.revision) throw Error('MODEL_SERVICE_CODEX_DESKTOP_CHANGED');
      writes.push(change);
      state = { ...state, revision: writes.length.toString(16).padStart(32, '0'),
        enabled: change.enabled, targetIds: change.targetIds, order: change.order,
        ...(change.thresholdPercent !== undefined && { thresholdPercent: change.thresholdPercent }) };
      return state;
    },
    codexDesktopAccount() { assert.fail('Editing preferences cannot call manual switch'); },
  };
  const operations = subscriptionLoginOperations(owner, run => run(), identity, input => {
    if (input.request.headers.origin) throw Error('MODEL_SERVICE_ACCESS_DENIED');
  }).filter(op => op.contract.operationId.startsWith('manager.model-services.codex-desktop-auto-switch.'));
  assert.deepEqual(operations.map(op => [op.contract.method, op.contract.operationId.split('.').at(-1)]),
    [['GET', 'read'], ['POST', 'update']]);
  for (const op of operations) assert.equal(op.contract.pathTemplate, '/api/model-services/codex-desktop-auto-switch');
  const [get, post] = operations.map(compileApiOperation);
  async function call(body, extra = {}) {
    const op = body ? post : get;
    const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    request.socket = { remoteAddress: '127.0.0.1' };
    request.headers = { host: '127.0.0.1', ...(body && { 'content-type': 'application/json',
      [generation]: identity.applicationGenerationId, [manager]: identity.managerInstanceId }), ...extra };
    const input = await readApiOperationInput(op, request, new URL('http://127.0.0.1/api/model-services/codex-desktop-auto-switch'), {});
    const response = await op.handler(input);
    validateApiOperationResult(op, response);
    return response;
  }
  return { call, writes };
}

test('read and save auto-switch priorities without reordering or replaying a stale revision', async () => {
  const { call, writes } = fixture();
  const read = await call();
  assert.equal(read.status, 200);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.deepEqual(read.body.data.identity, identity);
  const result = await call(update);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.identity, identity);
  assert.deepEqual(result.body.data.targetIds, [second, first]);
  assert.deepEqual(result.body.data.order, update.order);
  assert.deepEqual((await call()).body, result.body);
  assert.equal((await call(update)).status, 409);
  assert.deepEqual(writes, [update]);
  assert.equal((await call({ ...update, expectedRevision: result.body.data.revision, enabled: false, targetIds: [],
    expectedCurrentId: null, expectedCurrentRevision: null, confirmRestart: false })).status, 200);
});

test('the API forwards integer thresholds and rejects invalid percentages before writing', async () => {
  const { call, writes } = fixture();
  for (const thresholdPercent of [-1, 100, 2.5, '2', null, false, {}]) {
    await assert.rejects(call({ ...update, thresholdPercent }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  }
  assert.deepEqual(writes, []);
  for (const thresholdPercent of [0, 2, 99]) {
    const before = (await call()).body.data;
    const change = { ...update, expectedRevision: before.revision, thresholdPercent };
    const result = await call(change);
    assert.equal(result.status, 200);
    assert.deepEqual(writes.at(-1), change);
    assert.equal((await call()).body.data.thresholdPercent, thresholdPercent);
  }
});

test('a disabled rule may retain priorities with no active sign-in and support up to 128 rows', async () => {
  const { call, writes } = fixture();
  const order = Array.from({ length: 128 }, (_, n) => n.toString(16).padStart(64, '0'));
  const change = { ...update, enabled: false, confirmRestart: false, expectedCurrentId: null,
    expectedCurrentRevision: null, order, targetIds: order };
  assert.equal((await call(change)).status, 200);
  assert.deepEqual(writes, [change]);
});

test('only confirmed, bound changes with distinct opaque IDs reach the owner', async () => {
  const { call, writes } = fixture();
  const tooMany = Array.from({ length: 129 }, (_, n) => n.toString(16).padStart(64, '0'));
  for (const edit of [
    { expectedRevision: 'invalid' }, { expectedRevision: undefined }, { confirmRestart: false }, { confirmRestart: undefined },
    { expectedCurrentId: null }, { expectedCurrentRevision: null }, { targetIds: [] }, { targetIds: [first, first] },
    { order: [second, second] }, { targetIds: ['user@example.invalid'] }, { order: tooMany }, { targetIds: tooMany },
    { resume: 'yes' }, { tokens: {} },
  ]) await assert.rejects(call({ ...update, ...edit }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  assert.equal((await call(undefined, { origin: 'other' })).status, 403);
  assert.equal((await call(update, { origin: 'other' })).status, 403);
  for (const key of [generation, manager]) assert.equal((await call(update, { [key]: 'stale' })).status, 409);
  assert.deepEqual(writes, []);
});

test('return stable setting errors without exposing private details', async () => {
  for (const [code, status] of [['INVALID', 400], ['CHANGED', 409], ['BUSY', 409], ['UNAVAILABLE', 503], ['private', 503]]) {
    const { call } = fixture(() => { throw Error('MODEL_SERVICE_CODEX_DESKTOP_' + code); });
    const result = await call(update);
    assert.equal(result.status, status);
    assert.equal(result.body.message, code === 'private' ? 'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE'
      : 'MODEL_SERVICE_CODEX_DESKTOP_' + code);
  }
});
