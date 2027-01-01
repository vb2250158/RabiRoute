import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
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
  const replyError = (error, fallback) => ({ status: /ACCESS_DENIED|SHARING_DISABLED/.test(error.message) ? 403 : 409,
    body: { code: -1, message: /^MODEL_SERVICE_|^ASSISTANT_/.test(error.message) ? error.message : fallback } });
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

test('opted-in background retries only interrupted drawings and proxy failures, once, inside the original deadline', { timeout: 9000 }, async t => {
  const { call, calls, subscribe } = fixture(t);
  const body = { ...requestBody(), ids, retryTransient:true };
  assert.equal((await call('current')).body.data.retrySupported, true);
  await call('start', { body });
  const live = await subscribe(body.id);
  const draft = '<html><svg>' + 'x'.repeat(16413);
  calls[0].onPreview(draft);
  calls[0].reject(Error('unexpected stream break'));
  calls[1].reject(Error('MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE'));
  const waiting = [(await live.frames.next()).value.data, (await live.frames.next()).value.data];
  assert.ok(waiting.every(f => f.retrying && f.state === 'output' && f.end === undefined));
  assert.equal(waiting.find(f => f.index === 0).text, draft);
  const second = await subscribe(body.id);
  assert.equal((await second.frames.next()).value.data.retrying, true);
  second.cancel();
  await second.frames.return();
  for (let i = 0; i < 200 && calls.length < 4; i++) await delay(25);
  assert.equal(calls.length,4);
  const result = '<svg>' + 'z'.repeat(70000) + '</svg>';
  for (const original of calls.slice(0,2)) {
    const retry = calls.slice(2).find(c => c.id === original.id);
    assert.equal(retry.revision, original.revision);
    assert.equal(retry.signal, original.signal);
    assert.equal(retry.input, original.input);
    assert.equal(retry.reasoningEffort, original.reasoningEffort);
    assert.ok(retry.generationTimeoutMs > 0 && retry.generationTimeoutMs < 600000);
    original.onPreview('late data');
    if (original.id === ids[0]) retry.resolve(result);
    else retry.reject(Error('MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE'));
  }
  await setImmediate();
  let text = draft;
  const terminal = [];
  for await (const { data } of live.frames) {
    assert.equal(data.attempt,2);
    if (data.index === 0) text = text.slice(0,data.offset) + data.text;
    if (data.end) terminal[data.index] = data.state;
  }
  assert.ok(text === result);
  assert.deepEqual(terminal,['complete','error']);
  assert.equal(calls.length,4);
  assert.equal((await call('current')).body.data.job.running,false);
});

test('stopping during backoff cancels the pending row and never repeats completed siblings', async t => {
  const { call, calls, subscribe } = fixture(t);
  const body = { ...requestBody(), ids, retryTransient:true };
  await call('start',{body});
  calls[0].resolve('<svg></svg>');
  calls[1].onPreview('<svg>');
  calls[1].reject(Error('MODEL_SERVICE_LLM_INCOMPLETE'));
  await setImmediate();
  const live = await subscribe(body.id);
  await call('stop',{path:{id:body.id}});
  const rows = [];
  for await (const { data } of live.frames) rows[data.index] = data;
  assert.equal(rows[0].state,'complete');
  assert.equal(rows[1].state,'stopped');
  assert.equal(rows[1].text,'<svg>');
  assert.equal(calls.length,2);
});

test('a closed drawing in the final message survives a lost acknowledgement without a second generation', async t => {
  const { Readable } = await import('node:stream');
  const { readSubscriptionText } = await import('./subscription-responses-http.mjs');
  const drawing = '<svg><circle r="3"/></svg>';
  for (const prefix of ['', '<svg>', drawing]) {
    const { call, calls, subscribe } = fixture(t);
    const body = { ...requestBody(), retryTransient: true };
    await call('start', { body });
    const events = prefix ? [{ type: 'response.output_text.delta', delta: prefix }] : [];
    events.push({ type: 'response.output_item.done', item: {
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: drawing }],
    } });
    const stream = Readable.from(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n'));
    calls[0].resolve(readSubscriptionText(stream, calls[0].onPreview));
    await setImmediate();
    assert.equal((await call('current')).body.data.job.running, false);
    const live = await subscribe(body.id);
    const { data } = (await live.frames.next()).value;
    assert.equal(data.code, 'MODEL_SERVICE_LLM_INCOMPLETE');
    assert.equal(data.text, drawing);
    assert.equal(calls.length, 1);
    await live.frames.return();
  }
});

test('closed output, terminal failures, tools and legacy requests never start a second generation', async t => {
  for (const [code, text, marker] of [
    ['MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE','','legacy'],
    ['MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE','','denied'],
    ['MODEL_SERVICE_LLM_INCOMPLETE','<svg>','denied'],
    ['MODEL_SERVICE_CODEX_SIGNIN_REQUIRED',''],['MODEL_SERVICE_CODEX_RATE_LIMITED','<svg>'],
    ['MODEL_SERVICE_CODEX_PROXY_REQUIRED',''],['MODEL_SERVICE_ACCESS_DENIED',''],
    ['MODEL_SERVICE_LLM_OUTPUT_LIMIT','<svg>'],['MODEL_SERVICE_OPERATION_FAILED',''],
    ['MODEL_SERVICE_OPERATION_FAILED','<html><svg></svg></html>','closed'],
    ['MODEL_SERVICE_OPERATION_FAILED','<svg>','tool'],
  ]) {
    const { call, calls, subscribe } = fixture(t);
    const body = { ...requestBody(), retryTransient:marker !== 'legacy' };
    await call('start',{body});
    await setImmediate();
    calls[0].onPreview(text);
    if (marker === 'tool') calls[0].onTool({index:0,name:'tool',state:'started'});
    calls[0].reject(Object.assign(Error(code),marker === 'denied' ? {retryable:false} : {}));
    await setImmediate();
    assert.equal((await call('current')).body.data.job.running,false,code);
    const live = await subscribe(body.id);
    const {data} = (await live.frames.next()).value;
    assert.equal(data.code,marker === 'closed' ? 'MODEL_SERVICE_LLM_INCOMPLETE' : code);
    assert.equal(data.text,text);
    assert.equal(calls.length,1);
    await live.frames.return();
  }
});

test('retry rechecks permission and preserves the longer draft on another interruption', {timeout:8000}, async t => {
  await Promise.all([true,false].map(async revoke => {
    const {call, calls, access, subscribe} = fixture(t);
    const body = { ...requestBody(), retryTransient:true };
    await call('start',{body});
    const stream = await subscribe(body.id);
    calls[0].onPreview('<svg>first draft');
    calls[0].reject(Object.assign(Error('lost'),{code:'ECONNRESET'}));
    assert.equal((await stream.frames.next()).value.data.retrying,true);
    if (revoke) access.model = false;
    else {
      for (let i = 0; i < 200 && calls.length < 2; i++) await delay(25);
      calls[1].onPreview('<svg>');
      calls[1].reject(Error('MODEL_SERVICE_LLM_INCOMPLETE'));
    }
    let last;
    for await (const {data} of stream.frames) last=data;
    assert.equal(last.state,'error');
    assert.equal(last.code,revoke ? 'MODEL_SERVICE_ACCESS_DENIED' : 'MODEL_SERVICE_LLM_INCOMPLETE');
    assert.equal(last.text,revoke ? undefined : '<svg>first draft');
    assert.equal(calls.length,revoke ? 1 : 2);
  }));
});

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
