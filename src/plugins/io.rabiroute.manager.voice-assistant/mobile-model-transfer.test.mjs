import assert from 'node:assert/strict';
import { constants, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto';
import test from 'node:test';
import { compileApiContract } from '../../manager/apiOperationContract.ts';
import { hasAuthenticatedConnectionRequest, markAuthenticatedConnectionRequest } from '../../manager/connectionRequestAccess.ts';
import { rabiLinkAgentDevicePrincipal, rabiLinkConnectionScope } from '../../manager/rabiLinkAgentDeviceConnection.ts';
import { issueInternalManagerHopHeaders } from '../../shared/internalManagerHop.ts';
import { mobileModelTransferOperations } from './src/mobile-model-transfer.mjs';

const path = '/api/model-services/transfer/mobile';
const phone = 'rabi-phone-1234567812345678';
const id = 'a'.repeat(64);
const service = { kind: 'llm', name: 'Example', model: 'example', provider: 'compatible',
  endpoint: 'https://models.example.test/v1', apiKey: 'fixture-key' };
const identity = { applicationGenerationId: 'generation', managerInstanceId: 'manager' };
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const body = { id, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  nonce: randomBytes(16).toString('base64') };

function fixture(t) {
  const app = { enabled: true, url: 'https://relay.example.test', deviceId: 'pc', token: 'fixture-app' };
  const account = { ...app, token: 'fixture-host', accountId: 'account' };
  const alias = 'legacy-' + createHash('sha256').update(JSON.stringify(['app', phone, ''])).digest('hex').slice(0, 32);
  const paired = { appId: 'app', id: phone, deviceKind: 'phone', guid: '', online: true };
  const state = { paired, owned: { ...paired, id: alias }, shared: true, live: true, prepared: 0, reads: 0, queries: 0,
    payload: { service: { ...service, refreshToken: 'fixture-cache', extra: 'ignored' } }, app, account };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.queries++;
    assert.equal(url, 'https://relay.example.test/api/rabilink/peers?includePortable=phone');
    assert.equal(options.redirect, 'error');
    if (state.offline) throw Error('fixture-key');
    const host = options.headers['x-rabilink-token'] === 'fixture-host';
    return Response.json({ code: 0, ok: true, appId: host ? 'account-app' : 'app', peers: [host ? state.owned : state.paired] });
  });
  const ports = { rabiLinkHostAccount: { relay: () => state.account }, rabiLinkRelayConfigForMeta: () => state.app,
    rabiLinkAgentDevicePrincipal, hasAuthenticatedConnectionRequest };
  const allowed = (kind, selection) => kind === 'llm' && selection === 'api:local' && state.shared;
  const owner = {
    async transferableServices(kind, policy, options) {
      state.reads++;
      assert.deepEqual(options, { mobile: true });
      if (!policy(kind, 'api:local')) return [];
      return [{ ...service, id }, { ...service, id, provider: 'codex-subscription' }, { ...service, id, provider: 'workbuddy-cli' }];
    },
    async prepareModelTransfer(kind, requested, policy, options) {
      state.prepared++;
      assert.deepEqual(options, { mobile: true });
      if (requested !== id || !policy(kind, 'api:local')) throw Error('MODEL_SERVICE_TRANSFER_CHANGED');
      state.beforeReturn?.();
      return state.payload;
    },
  };
  const operations = mobileModelTransferOperations(owner, run => run(), identity, ports, () => allowed);
  const request = (method, source = phone, kind = 'peer', config = app) => {
    const headers = { 'x-rabiroute-expected-application-generation-id': identity.applicationGenerationId,
      'x-rabiroute-expected-manager-instance-id': identity.managerInstanceId,
      ...(source ? issueInternalManagerHopHeaders({ kind, generation: identity.applicationGenerationId,
        deviceId: source, method, target: path, scope: rabiLinkConnectionScope(config) }, () => state.live) : {}) };
    const req = { method, url: path, headers, socket: { remoteAddress: '127.0.0.1' } };
    markAuthenticatedConnectionRequest(req);
    return req;
  };
  const call = async (req, data = body) => {
    const reply = await operations.find(item => item.contract.method === req.method).handler({
      request: req, body: req.method === 'POST' ? data : undefined, signal: new AbortController().signal,
    });
    assert.doesNotMatch(JSON.stringify(reply), /fixture-key|fixture-cache|apiKey|refreshToken|example\.test/);
    assert.equal(reply.headers['cache-control'], 'no-store');
    return reply;
  };
  return { operations, request, call, state };
}

test('internal phone operations list only public model fields and seal the exact configured API', async t => {
  const { operations, request, call, state } = fixture(t);
  assert.deepEqual(operations.map(compileApiContract).map(item => item.contract.exposure), ['internal', 'internal']);
  const list = await call(request('GET'));
  assert.deepEqual(list.body, { code: 0, data: { services: [{ id, name: 'Example', model: 'example', provider: 'compatible' }] } });
  assert.equal(state.prepared, 0);
  const reply = await call(request('POST'));
  assert.equal(reply.status, 200);
  const { wrappedKey, iv, ciphertext } = reply.body.data;
  const key = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(wrappedKey, 'base64'));
  assert.equal(key.length, 32);
  assert.equal(Buffer.from(iv, 'base64').length, 12);
  const bytes = Buffer.from(ciphertext, 'base64');
  function open(aad) {
    const codec = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    codec.setAAD(Buffer.from(aad, 'utf8'));
    codec.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([codec.update(bytes.subarray(0, -16)), codec.final()]).toString('utf8'));
  }
  assert.deepEqual(open(id + '\n' + body.nonce), service);
  assert.throws(() => open(id + '\nother'));
  assert.throws(() => open('other\n' + body.nonce));
});

test('Web, ordinary Agents, general relays, other hosts, forged and replayed hops cannot read or request credentials', async t => {
  const { request, call, state } = fixture(t);
  for (const method of ['GET', 'POST']) {
    const forged = request(method);
    forged.headers['x-rabilink-internal-hop'] = 'invalid';
    const web = request(method);
    web.headers['x-rabilink-computer-webgui'] = '1';
    const stale = request(method);
    stale.headers['x-rabilink-tunnel-device-id'] = 'rabi-phone-other';
    for (const req of [request(method, ''), request(method, 'other-pc'), request(method, '$application'),
      request(method, phone, 'relay'), request(method, phone, 'peer', state.account), forged, web, stale])
      assert.equal((await call(req)).status, 403);
  }
  assert.equal(state.queries, 0);
  assert.equal(state.prepared, 0);
  assert.equal(state.reads, 0);
  const req = request('GET');
  assert.equal((await call(req)).status, 200);
  assert.equal((await call({ ...req })).status, 403);
});

test('phone must be paired and online in this account and the original authenticated session must still be current', async t => {
  const { request, call, state } = fixture(t);
  const original = state.owned;
  for (const changes of [{ appId: 'other' }, { online: false }, { id: 'legacy-other' }, { deviceKind: 'pc' }]) {
    state.owned = { ...original, ...changes };
    assert.equal((await call(request('POST'))).status, 403);
  }
  state.owned = original;
  state.paired.online = false;
  assert.equal((await call(request('GET'))).status, 403);
  state.paired.online = true;
  state.offline = true;
  assert.equal((await call(request('POST'))).status, 503);
  state.offline = false;
  assert.equal(state.prepared, 0);
  const stale = request('POST');
  stale.headers['x-rabiroute-expected-manager-instance-id'] = 'old';
  assert.equal((await call(stale)).status, 409);
  state.shared = false;
  assert.deepEqual((await call(request('GET'))).body.data.services, []);
  assert.equal((await call(request('POST'))).status, 409);
  state.shared = true;
  state.beforeReturn = () => { state.account.accountId = 'other'; };
  assert.equal((await call(request('POST'))).status, 403);
  state.beforeReturn = () => { state.live = false; };
  assert.equal((await call(request('POST'))).status, 403);
});

test('reject untrusted inputs before opening secrets and never wrap a subscription, CLI or cleartext endpoint', async t => {
  const { request, call, state } = fixture(t);
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' });
  for (const changes of [{ publicKey: 'bad' }, { publicKey: ec.toString('base64') }, { nonce: 'bad' },
    { nonce: randomBytes(17).toString('base64') }, { id: 'wrong' }, { endpoint: service.endpoint }])
    assert.equal((await call(request('POST'), { ...body, ...changes })).status, 400);
  assert.equal(state.prepared, 0);
  for (const changes of [{ provider: 'codex-subscription' }, { provider: 'workbuddy-cli' }, { kind: 'tts' },
    { endpoint: 'http://example.test/v1' }, { apiKey: '' }]) {
    state.payload = { service: { ...service, ...changes } };
    assert.equal((await call(request('POST'))).status, 403);
  }
  state.payload = { account: { refreshToken: 'fixture-cache' } };
  assert.equal((await call(request('POST'))).status, 403);
});
