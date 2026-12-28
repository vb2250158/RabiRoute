import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { codexBatchJobOperations } from './codex-batch-jobs.mjs';

const prompt = '创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件';
const ids = ['a', 'b'].map(letter => 'codex-sub-' + letter.repeat(40));
const local = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } };
const requestBody = () => ({ id: randomUUID(), ids: ids.slice(0, 1), model: 'demo', input: prompt, reasoningEffort: 'high' });

function fixture(t) {
  const calls = [];
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const access = { request: true, model: true, readOnly: false };
  const owner = {
    sharedModelServices: async () => ({ services: ids.map(id => ({
      id, model: 'demo', provider: 'codex-subscription', invocation: 'generate-text', callable: true,
    })) }),
    chatModelServiceRevision: async () => 1,
    generateModelServiceText(options, signal) {
      const deferred = Promise.withResolvers();
      signal.throwIfAborted();
      signal.addEventListener('abort', () => deferred.reject(signal.reason), { once: true });
      calls.push({ ...options, signal, ...deferred });
      return deferred.promise;
    },
  };
  const authorizeRequest = input => {
    input.signal?.throwIfAborted();
    if (!access.request) throw Error('MODEL_SERVICE_ACCESS_DENIED');
  };
  const authorizeModel = (input, kind, model) => {
    const check = () => {
      authorizeRequest(input);
      if (!access.model || kind !== 'llm' || !ids.some(id => model === 'api:' + id))
        throw Error('MODEL_SERVICE_SHARING_DISABLED');
    };
    check();
    return check;
  };
  const replyError = error => ({ status: /ACCESS_DENIED|SHARING_DISABLED/.test(error.message) ? 403 : 409,
    body: { code: -1, message: error.message } });
  const routes = codexBatchJobOperations(owner, fn => fn(), authorizeModel, replyError, authorizeRequest,
    { signal: lifetime.signal, readOnly: () => access.readOnly });
  const call = (action, extra = {}) => routes.find(route =>
    route.contract.operationId === 'manager.model-services.codex-batch.' + action
  ).handler({ request: local, signal: new AbortController().signal, ...extra });
  async function subscribe(id) {
    const response = await call('events', { path: { id } });
    assert.equal(response.status, 200);
    const stream = response.stream;
    assert.equal((await stream.frames.next()).value.data.state, 'started');
    return stream;
  }
  return { call, calls, access, lifetime, subscribe };
}

test('losing the start request and closing a pending subscriber leave the same job available', { timeout: 4000 }, async t => {
  const { call, calls, subscribe } = fixture(t);
  assert.equal((await call('current')).body.data.job, null);
  const body = requestBody();
  const page = new AbortController();
  const { job } = (await call('start', { body, signal: page.signal })).body.data;
  assert.deepEqual(job, { id: body.id, ids: body.ids, model: body.model, reasoningEffort: 'high', start: job.start, running: true });
  assert.ok(Number.isSafeInteger(job.start));
  page.abort();
  const first = await subscribe(job.id);
  const waiting = first.frames.next();
  first.cancel();
  assert.equal((await waiting).done, true);
  const [model] = calls;
  assert.equal(model.signal.aborted, false);
  assert.equal(model.input, prompt);
  assert.deepEqual((await call('current')).body.data.job, job);

  model.onPreview('drawing');
  model.onTool({ index: 0, name: 'draw', state: 'started' });
  const second = await subscribe(job.id);
  const preview = (await second.frames.next()).value.data;
  assert.equal(preview.text, 'drawing');
  assert.equal(preview.tools[0].name, 'draw');
  second.cancel();
  await second.frames.return();
  model.resolve('<svg/>');
  await setImmediate();
  assert.equal((await call('current')).body.data.job.running, false);
  const last = await subscribe(job.id);
  const complete = (await last.frames.next()).value.data;
  assert.equal(complete.state, 'complete');
  assert.equal(complete.text, '<svg/>');
  assert.ok(complete.end >= job.start);
  assert.equal((await last.frames.next()).done, true);
  assert.equal(last.signal.aborted, false);
  assert.equal((await call('start', { body })).status, 409);
  assert.equal(calls.length, 1);
});

test('concurrent starts admit one batch and only its ID can stop unfinished rows', { timeout: 4000 }, async t => {
  const { call, calls, subscribe } = fixture(t);
  const first = { ...requestBody(), ids }, other = { ...requestBody(), ids };
  const responses = await Promise.all([first, other].map(body => call('start', { body })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const { id } = responses.find(r => r.status === 200).body.data.job;
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal((await call('start', { body: requestBody() })).status, 409);
  assert.notEqual((await call('stop', { path: { id: randomUUID() } })).status, 200);
  assert.ok(calls.every(c => !c.signal.aborted));
  calls[0].resolve('finished');
  await setImmediate();
  assert.equal((await call('stop', { path: { id } })).status, 200);
  assert.ok(calls[1].signal.aborted);
  const replay = await subscribe(id);
  const states = [];
  for await (const { data } of replay.frames) states[data.index] = data.state;
  assert.deepEqual(states, ['complete', 'stopped']);
  assert.equal((await call('start', { body: requestBody() })).status, 200);
  assert.notEqual((await call('events', { path: { id } })).status, 200);
});

test('new and replayed SSE streams reconstruct bounded large frames and retain per-row failures', { timeout: 4000 }, async t => {
  const { call, calls, subscribe } = fixture(t);
  const body = { ...requestBody(), ids };
  await call('start', { body });
  const live = await subscribe(body.id);
  const source = '<svg>' + '长文🚲'.repeat(65000) + '</svg>';
  calls[0].resolve(source);
  calls[1].reject(Error('MODEL_SERVICE_CODEX_RATE_LIMITED'));
  async function read(stream) {
    let text = '';
    const final = [];
    for await (const frame of stream.frames) {
      assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 256 * 1024);
      const { index, offset = 0, state, end, code, text: chunk } = frame.data;
      if (index === 0 && chunk !== undefined) {
        assert.ok(offset <= text.length);
        text = text.slice(0, offset) + chunk;
      }
      if (state !== 'output') {
        assert.ok(Number.isSafeInteger(end));
        final[index] = { state, end, code };
      }
    }
    assert.ok(text === source);
    assert.equal(final[0].state, 'complete');
    assert.equal(final[1].state, 'error');
    assert.equal(final[1].code, 'MODEL_SERVICE_CODEX_RATE_LIMITED');
    return final;
  }
  const originals = await read(live);
  assert.deepEqual(await read(await subscribe(body.id)), originals);
  assert.equal(calls.length, 2);
});

test('only local authorized requests can run the fixed prompt, inspect results or stop jobs', async t => {
  const { call, calls, access, lifetime } = fixture(t);
  const body = requestBody(), path = { id: body.id };
  assert.notEqual((await call('start', { body: { ...body, input: 'another prompt' } })).status, 200);
  access.readOnly = true;
  assert.notEqual((await call('start', { body })).status, 200);
  access.readOnly = false;
  access.model = false;
  assert.equal((await call('start', { body })).status, 403);
  access.model = true;
  assert.equal(calls.length, 0);
  assert.equal((await call('start', { body })).status, 200);
  for (const action of ['current', 'start', 'stop', 'events']) {
    const remote = { ...local, socket: { remoteAddress: '192.0.2.1' } };
    const proxy = { ...local, headers: { ...local.headers, 'x-rabiroute-peer-proxy': '1' } };
    for (const request of [remote, proxy]) assert.equal((await call(action, { request, path, body })).status, 403);
    access.request = false;
    assert.equal((await call(action, { path, body })).status, 403);
    access.request = true;
  }
  access.model = false;
  assert.equal((await call('events', { path })).status, 403);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  lifetime.abort();
  assert.ok(calls[0].signal.aborted);
});
