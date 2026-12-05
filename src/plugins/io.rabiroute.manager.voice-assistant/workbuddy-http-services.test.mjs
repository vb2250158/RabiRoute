import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { workBuddyHttpServices } from './src/workbuddy-http-services.mjs';

test('WorkBuddy model IDs submit Chat Completions and stream cumulative previews', async () => {
  const calls = [];
  const previews = [];
  const fixtureCredential = randomUUID();
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } };
  const service = workBuddyHttpServices({
    resolveDesktopAuthorization: async () => ({ id: 'fixture-user', accessToken: fixtureCredential }),
    async fetcher(url, options) {
      const path = new URL(url).pathname;
      calls.push({ path, options });
      if (path === '/v3/config') return Response.json({ code: 0, data: {
        agents: [{ name: 'cli', models: ['deepseek-v4.1-flash'] }],
        models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek Flash' }, { id: 'only-in-other-mode' }],
      } });
      return new Response([
        'data: {"choices":[{"delta":{"content":"O"}}]}',
        'data: {"choices":[{"delta":{"content":"K"}}]}',
        'data: [DONE]',
      ].join('\n\n') + '\n\n');
    },
  });

  const catalog = await service.list();
  assert.deepEqual(catalog.map(row => row.id), ['wb-http-eb1394ac7fc44dc30655e16d1ca9bc59b8549b0f']);
  assert.equal(await service.generate(catalog[0].id, 'test prompt', [image], new AbortController().signal,
    text => previews.push(text)), 'OK');
  assert.deepEqual(previews, ['O', 'OK']);
  assert.deepEqual(calls.map(call => call.path), ['/v3/config', '/v2/chat/completions']);
  const { options } = calls[1];
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.authorization, 'Bearer ' + fixtureCredential);
  assert.deepEqual(JSON.parse(options.body), {
    model: 'deepseek-v4.1-flash',
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: [{ type: 'text', text: 'test prompt' }, image] },
    ],
    stream: true,
  });
});
