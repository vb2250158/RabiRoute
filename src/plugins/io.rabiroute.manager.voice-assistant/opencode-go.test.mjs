import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatModel } from '../../../packages/desktop-voice-service/src/chat-model.mjs';
import { createOpenCodeGoCatalog, withOpenCodeGoSession } from './src/opencode-go.mjs';

test('OpenCode Go chat preserves authorization and keeps one outbound ID per conversation', async () => {
  const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
  const requests = [];
  const options = {
    provider: 'compatible',
    endpoint,
    model: 'fixture',
    async resolveCredential() { return 'test-token'; },
    async fetcher(url, init) {
      requests.push({ url, redirect: init.redirect, headers: init.headers });
      return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
    },
  };
  const regularOptions = { ...options, endpoint: 'https://opencode.ai/inference/openai/v1/chat/completions' };
  assert.equal(withOpenCodeGoSession(regularOptions), regularOptions);
  const otherOrigin = { ...options, endpoint: endpoint.replace('opencode.ai', 'example.test') };
  assert.equal(withOpenCodeGoSession(otherOrigin), otherOrigin);

  let sessionId = 'first-private-session';
  const chat = createChatModel(withOpenCodeGoSession(options, () => sessionId));
  async function complete(model) {
    const response = await model.promptStreaming([{ role: 'user', content: 'Test' }], { retainHistory: false });
    assert.deepEqual(await response.read(), { done: false, value: 'OK' });
    assert.equal((await response.read()).done, true);
  }
  await complete(chat);
  await complete(chat);
  sessionId = 'second-private-session';
  await complete(chat);
  chat.destroy();

  for (const request of requests) {
    assert.equal(request.url, endpoint);
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.get('authorization'), 'Bearer test-token');
    assert.match(request.headers.get('user-agent'), /^RabiRoute\b/);
  }
  const ids = requests.map(({ headers }) => headers.get('x-opencode-session'));
  assert.match(ids[0], /^ses_[a-f0-9]{32}$/);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);

  const oneShot = createChatModel(withOpenCodeGoSession(options));
  await complete(oneShot);
  const another = createChatModel(withOpenCodeGoSession(options));
  await complete(another);
  assert.notEqual(requests.at(-2).headers.get('x-opencode-session'), requests.at(-1).headers.get('x-opencode-session'));
  oneShot.destroy();
  another.destroy();
});

test('OpenCode Go expands a single credential into distinct, stable text model selections', async () => {
  let calls = 0, fail = false;
  const catalog = createOpenCodeGoCatalog({ fetcher: async (url, options) => {
    calls++;
    assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/models');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'Bearer fixture');
    if (fail) return new Response(null, { status: 503 });
    return Response.json({ data: [
      { id: 'default', name: 'Default', type: 'chat' },
      { id: 'secondary', name: 'Secondary', type: 'chat' },
      { id: 'embedding', type: 'embedding' },
      { id: 'secondary', name: 'Secondary', type: 'chat' },
    ] });
  } });
  const row = { id: 'connection', kind: 'llm', provider: 'compatible', name: 'OpenCode API', model: 'default',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions', configured: true };
  const resolveKey = async () => 'fixture';
  const [first, second] = await Promise.all([catalog.models(row, resolveKey), catalog.models(row, resolveKey)]);
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map(model => model.model), ['default', 'secondary']);
  assert.equal(first[0].id, row.id);
  assert.match(first[1].id, /^oc-go-[a-f0-9]{48}$/);
  assert.equal(first[1].connectionId, row.id);
  assert.equal(first[1].modelLabel, 'Secondary');
  assert.ok(!JSON.stringify(first).includes('fixture'));
  fail = true;
  catalog.invalidate(row.id, true);
  assert.deepEqual(await catalog.models(row, resolveKey), first);
  assert.equal(calls, 2);
});
