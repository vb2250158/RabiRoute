import assert from 'node:assert/strict';
import test from 'node:test';
import { arkReasoningLevels, createChatModel } from '../src/chat-model.mjs';

const endpoint = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
const responses = 'https://ark.cn-beijing.volces.com/api/v3/responses';
const messages = [{ role: 'user', content: '继续' }];
const sse = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';
const delta = content => sse({ choices: [{ index: 0, delta: { content } }] });
const stop = sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const output = text => sse({ type: 'response.output_text.delta', delta: text });
const complete = details => sse({ type: 'response.completed', response: { status: 'completed', ...details } });
const fixture = options => createChatModel({
  provider: 'volcengine', endpoint, model: 'ep-fixture',
  resolveCredential: async () => 'fixture-credential',
  fetcher: async () => { throw Error('UNEXPECTED_NETWORK'); }, ...options,
});

async function readAll(reader) {
  const chunks = [];
  for (;;) {
    const item = await reader.read();
    if (item.done) return chunks;
    chunks.push(item.value);
  }
}

test('Ark pins the literal credential endpoint before resolving credentials, even in Responses mode', async () => {
  let resolved = 0;
  for (const bad of [responses, endpoint + '/', endpoint + '?key=fixture', endpoint + '#',
    endpoint.replace('/api/', '/unused/../api/'), endpoint.replace('.com/', '.com:443/'),
    'https://ark.cn-beijing.volces.com.example.test/api/v3/chat/completions',
    'https://ark.cn-beijing.volces.com@untrusted.example.test', 'http://localhost', 'invalid']) {
    assert.throws(() => fixture({ endpoint: bad, arkProtocol: 'responses', resolveCredential() { resolved++; } }),
      /ASSISTANT_MODEL_ENDPOINT_INVALID/);
  }
  assert.equal(resolved, 0);
  for (const key of [undefined, ' ', 'line\nbreak', 'ck_fixture']) {
    await assert.rejects(fixture({ resolveCredential: () => key }).promptStreaming(messages), /CREDENTIAL/);
  }
});

test('Ark Chat uses the saved endpoint by default, streams answer only and counts the last usage once', async () => {
  const history = [], usage = [];
  const model = fixture({
    reasoningEffort: 'ultra', onUsage: sample => usage.push(sample), onHistoryChange: item => history.push(item),
    fetcher: async (url, init) => {
      assert.equal(url, endpoint);
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Bearer fixture-credential');
      assert.deepEqual(JSON.parse(init.body), {
        model: 'ep-fixture', stream: true, stream_options: { include_usage: true }, reasoning_effort: 'ultra',
        messages: [{ role: 'user', content: [
          { type: 'text', text: '继续' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQI=' } },
        ] }],
      });
      return new Response(sse({ choices: [{ delta: { reasoning_content: 'private' } }] }) + delta('答') +
        sse({ choices: [{ index: 1, delta: { content: 'other' } },
          { index: 0, delta: { content: '案' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }) +
        sse({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 7 } } }) + done);
    },
  });
  const reader = await model.promptStreaming(messages, { readCompanionImage: () => Buffer.from([1, 2]) });
  assert.deepEqual(await readAll(reader), ['答', '案']);
  assert.deepEqual(usage, [{ inputTokens: 9, outputTokens: 4, cachedTokens: 7, uncachedTokens: 2, measuredCacheInput: 9 }]);
  assert.deepEqual(history, [[...messages, { role: 'assistant', content: '答案' }]]);
});

test('Ark Responses keeps local context, projects a transient tool image and reads split UTF-8 and SSE frames', async () => {
  const history = [], usage = [], bodies = [], resolved = [];
  const initialPrompts = [{ role: 'system', content: '简洁' }];
  const initialHistory = [{ role: 'user', content: '上文' }, { role: 'assistant', content: '收到' }];
  const live = { kind: 'user-input', protocol: 'fixture', requestId: 'turn', companionContext: 'private', recentSpeech: 'private' };
  const input = [{ role: 'user', content: JSON.stringify(live) }];
  const model = fixture({
    arkProtocol: 'responses', reasoningEffort: 'high', initialPrompts, initialHistory,
    resolveCredential(url) { resolved.push(url); return 'fixture-credential'; },
    onHistoryChange: item => history.push(item), onUsage: sample => usage.push(sample),
    fetcher: async (url, init) => {
      assert.equal(url, responses);
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Bearer fixture-credential');
      bodies.push(JSON.parse(init.body));
      const body = ': heartbeat\n\n' + sse({ type: 'response.reasoning_summary_text.delta', delta: 'private' })
        + 'event: response.output_text.delta\ndata: {\ndata: "delta":"看"}\n\n' + output('见')
        + sse({ type: 'response.output_text.done', text: '看见' })
        + complete({ usage: { input_tokens: 12, output_tokens: 5, input_tokens_details: { cached_tokens: 3 } },
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '看见' }] }] });
      return new Response(new ReadableStream({ start(controller) {
        for (const byte of Buffer.from(body)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      } }));
    },
  });
  const reader = await model.promptStreaming(input, { readToolImage: () => ({ mimeType: 'image/png', data: 'AQI=' }) });
  assert.deepEqual(await readAll(reader), ['看', '见']);
  assert.deepEqual(bodies[0], {
    model: 'ep-fixture', stream: true, store: false, reasoning: { effort: 'high' },
    input: [...initialPrompts, ...initialHistory, { role: 'user', content: [
      { type: 'input_text', text: input[0].content }, { type: 'input_image', image_url: 'data:image/png;base64,AQI=' },
    ] }],
  });
  assert.deepEqual(usage, [{ inputTokens: 12, outputTokens: 5, cachedTokens: 3, uncachedTokens: 9, measuredCacheInput: 12 }]);
  assert.deepEqual(await readAll(await model.promptStreaming(messages, { retainHistory: false })), ['看', '见']);
  assert.deepEqual(resolved, [endpoint, endpoint]);
  assert.equal(history.length, 1);
  assert.deepEqual(bodies[1].input, [...initialPrompts, ...history[0], ...messages]);
  assert.equal(history[0].at(-1).content, '看见');
  assert.doesNotMatch(JSON.stringify([history, bodies[1]]), /private|base64|fixture-credential/);
});

test('Ark efforts follow protocol capabilities, omit model defaults and never change compatible requests', async () => {
  assert.deepEqual(arkReasoningLevels('responses'), ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(arkReasoningLevels(), [...arkReasoningLevels('responses'), 'ultra']);
  for (const reasoningEffort of ['ultra', 'custom', false, { effort: 'high' }]) {
    assert.throws(() => fixture({ arkProtocol: 'responses', reasoningEffort }), /REASONING_EFFORT_INVALID/);
  }
  for (const options of [{}, { arkProtocol: 'responses', reasoningEffort: '' },
    { provider: 'compatible', endpoint: 'https://fixture.test/chat/completions', arkProtocol: 'responses', reasoningEffort: 'max' }]) {
    const useResponses = !options.provider && options.arkProtocol === 'responses';
    const model = fixture({ ...options, fetcher: async (url, init) => {
      assert.equal(url, useResponses ? responses : options.endpoint ?? endpoint);
      assert.deepEqual(JSON.parse(init.body), { model: 'ep-fixture', stream: true,
        ...(useResponses ? { store: false, input: messages } : { messages }) });
      return new Response(useResponses ? complete({ output: [
        { type: 'reasoning', summary: [{ text: 'private' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
      ] }) + done : delta('ok') + (options.provider ? '' : stop) + done);
    } });
    assert.deepEqual(await readAll(await model.promptStreaming(messages)), ['ok']);
  }
});

test('Ark never commits partial, failed, malformed, filtered or reasoning-only results and releases the model', async () => {
  const partial = output('partial');
  for (const [arkProtocol, body, code] of [
    ['chat', delta('partial') + done, 'STREAM_INCOMPLETE'],
    ['chat', delta('partial') + stop, 'STREAM_INCOMPLETE'],
    ['chat', delta('partial') + sse({ choices: [{ finish_reason: 'length' }] }) + done, 'STREAM_INCOMPLETE'],
    ['chat', delta('partial') + sse({ choices: [{ finish_reason: 'content_filter' }] }) + done, 'STREAM_INCOMPLETE'],
    ['chat', sse({ error: { message: 'fixture-credential' } }), 'PROVIDER_ERROR'],
    ['responses', partial, 'STREAM_INCOMPLETE'],
    ['responses', partial + done, 'STREAM_INCOMPLETE'],
    ['responses', partial + complete({ status: 'incomplete' }), 'STREAM_INCOMPLETE'],
    ['responses', partial + sse({ type: 'response.incomplete' }), 'STREAM_INCOMPLETE'],
    ['responses', partial + sse({ type: 'response.failed', response: { error: { message: 'fixture-credential' } } }), 'PROVIDER_ERROR'],
    ['responses', partial + 'event: error\ndata: {"message":"fixture-credential"}\n\n', 'PROVIDER_ERROR'],
    ['responses', 'data: fixture-credential\n\n', 'RESPONSE_INVALID'],
    ['responses', sse({ type: 'response.reasoning_summary_text.delta', delta: 'hidden' }) + complete(), 'EMPTY'],
    ['responses', output('x'.repeat(128001)), 'RESPONSE_LIMIT'],
  ]) {
    const history = [], usage = [];
    let failed = false;
    const model = fixture({ arkProtocol, onHistoryChange: next => history.push(next), onUsage: item => usage.push(item),
      fetcher: async () => {
        if (!failed) { failed = true; return new Response(body); }
        return new Response(arkProtocol === 'chat' ? delta('ok') + stop + done : output('ok') + complete());
      } });
    await assert.rejects(readAll(await model.promptStreaming(messages)), { message: 'ASSISTANT_MODEL_' + code });
    assert.deepEqual(history, []);
    assert.deepEqual(await readAll(await model.promptStreaming(messages)), ['ok']);
    assert.deepEqual(history, [[...messages, { role: 'assistant', content: 'ok' }]]);
    assert.equal(usage.length, 2);
  }
});

test('Ark cancels a pending read, discards late frames and prevents reusing a busy model', async () => {
  for (const mode of ['cancel', 'abort', 'destroy']) {
    const owner = new AbortController(), history = [];
    let closed = 0;
    const model = fixture({ signal: owner.signal, arkProtocol: 'responses', onHistoryChange: entry => history.push(entry),
      fetcher: async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.from(output('partial'))); },
        cancel() { closed++; },
      })) });
    const reader = await model.promptStreaming(messages);
    await assert.rejects(model.promptStreaming(messages), /ASSISTANT_MODEL_BUSY/);
    assert.deepEqual(await reader.read(), { done: false, value: 'partial' });
    const pending = reader.read();
    if (mode === 'cancel') {
      await reader.cancel();
      assert.deepEqual(await pending, { done: true });
      await (await model.promptStreaming(messages)).cancel();
      assert.equal(closed, 2);
    } else {
      if (mode === 'abort') owner.abort();
      else model.destroy();
      await assert.rejects(pending, { name: 'AbortError' });
      assert.equal(closed, 1);
    }
    await reader.cancel();
    assert.deepEqual(history, []);
  }
});

test('Ark HTTP failures hide body and credential, abort during resolution prevents a late request', async () => {
  const model = fixture({ fetcher: async () => new Response('fixture-credential', { status: 403 }) });
  await assert.rejects(model.promptStreaming(messages), { message: 'ASSISTANT_MODEL_HTTP_403' });
  let fetches = 0;
  const owner = new AbortController();
  const late = fixture({ signal: owner.signal, resolveCredential() { owner.abort(); return 'fixture-credential'; },
    fetcher: async () => { fetches++; } });
  await assert.rejects(late.promptStreaming(messages), { name: 'AbortError' });
  assert.equal(fetches, 0);
});

test('Ark projects existing workbench media parts without copying attachment bytes into local history', async () => {
  const image = 'data:image/png;base64,AQI=', video = 'data:video/mp4;base64,AwQ=';
  const parts = [{ type: 'text', text: '说明' }, { type: 'image_url', image_url: { url: image } },
    { type: 'video_url', video_url: { url: video } }, { type: 'input_audio', input_audio: { format: 'wav', data: 'BQY=' } }];
  for (const arkProtocol of ['chat', 'responses']) {
    const history = [];
    const model = fixture({ arkProtocol, onHistoryChange: item => history.push(item), fetcher: async (_url, init) => {
      const request = JSON.parse(init.body);
      if (arkProtocol === 'chat') {
        assert.deepEqual(request.messages[0].content, parts);
        return new Response(delta('结果') + stop + done);
      }
      assert.deepEqual(request.input[0].content, [
        { type: 'input_text', text: '说明' }, { type: 'input_image', image_url: image },
        { type: 'input_video', video_url: video }, { type: 'input_audio', audio_url: 'data:audio/wav;base64,BQY=' },
      ]);
      return new Response(output('结') + complete({ output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '结果' }] },
      ] }));
    } });
    assert.equal((await readAll(await model.promptStreaming([{ role: 'user', content: parts }]))).join(''), '结果');
    assert.deepEqual(history, [[{ role: 'user', content: '说明' }, { role: 'assistant', content: '结果' }]]);
  }
});

test('Ark network and stream errors cannot echo request headers through the model error', async () => {
  for (const source of ['request', 'stream']) {
    const model = fixture({ fetcher: async (_url, init) => {
      const failure = Error('Transport failed ' + init.headers.authorization);
      if (source === 'request') throw failure;
      return new Response(new ReadableStream({ start(controller) { controller.error(failure); } }));
    } });
    await assert.rejects(async () => readAll(await model.promptStreaming(messages)), { message: 'ASSISTANT_MODEL_PROVIDER_ERROR' });
  }
});
