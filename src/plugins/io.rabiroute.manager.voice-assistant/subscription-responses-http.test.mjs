import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { subscriptionTokenUsername } from './src/subscription-oauth.mjs';
import { readSubscriptionText } from './src/subscription-responses-http.mjs';

const response = (...events) => Readable.from(events.map(event => `data: ${JSON.stringify(event)}\n\n`));
const message = text => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const delta = (text, outputIndex = 0) => ({ type: 'response.output_text.delta', delta: text, output_index: outputIndex });
const done = (item, outputIndex = 0) => ({ type: 'response.output_item.done', item, output_index: outputIndex });
const completed = output => ({ type: 'response.completed', response: { output } });

test('reads a Grok stream whose only text is in the completed message item', async () => {
  assert.equal(await readSubscriptionText(response(
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'm1' } },
    done(message('ok')),
    completed()
  )), 'ok');
});

test('uses each final message once and keeps other streamed messages in output order', async () => {
  const previews = [];
  assert.equal(await readSubscriptionText(response(
    delta('tail', 2),
    done({ type: 'reasoning', content: [{ type: 'output_text', text: 'hidden' }] }, 1),
    delta('he'),
    delta('ad'),
    done(message('head')),
    completed()
  ), text => previews.push(text)), 'headtail');
  assert.deepEqual(previews, ['tail', 'hetail', 'headtail']);
});

test('reads final response text and rejects unfinished or oversized streams', async () => {
  assert.equal(await readSubscriptionText(response(
    delta('partial'),
    completed([message('complete'), { type: 'function_call', arguments: '{"private":true}' }])
  )), 'complete');
  await assert.rejects(readSubscriptionText(response(done(message('partial')), { type: 'response.incomplete' })),
    { message: 'MODEL_SERVICE_LLM_INCOMPLETE' });
  await assert.rejects(readSubscriptionText(response(completed([message('a'.repeat(24_001))]))),
    { message: 'MODEL_SERVICE_LLM_OUTPUT_LIMIT' });
});
test('reads a full username from an older Codex grant profile', () => {
  const claims = { 'https://api.openai.com/profile': { email: 'username+codex@example.test' } };
  const token = 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';
  assert.equal(subscriptionTokenUsername(token), 'username+codex@example.test');
  assert.equal(subscriptionTokenUsername('opaque-token'), undefined);
});
