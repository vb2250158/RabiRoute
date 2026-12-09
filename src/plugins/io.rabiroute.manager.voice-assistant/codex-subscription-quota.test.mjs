import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { normalizeDshCodexQuota, readDshCodexSearch } from './src/codex-dsh-http.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createVoiceAssistantOperations } from './src/operations.mjs';

test('Codex web search returns provider-reported citations only after a complete search call', async () => {
  const message = {type:'message',content:[{type:'output_text',text:'摘要',annotations:[
    {type:'url_citation',title:'Official',url:'https://example.org/source'},
    {type:'url_citation',title:'Unsafe',url:'file:///secret'},
  ]}]};
  const stream = output => Readable.from(['data: '+JSON.stringify({type:'response.completed',response:{output}})+'\n']);
  assert.deepEqual(await readDshCodexSearch(stream([{type:'web_search_call',status:'completed'}, message])), {
    summary:'摘要',sources:[{title:'Official',url:'https://example.org/source',snippet:''}],
  });
  await assert.rejects(readDshCodexSearch(stream([message])), /MODEL_SERVICE_CODEX_SEARCH_UNCONFIRMED/);

  const completedSearch = { type:'response.output_item.done', item:{
    type:'web_search_call', status:'completed', action:{type:'search', sources:[{url:'https://example.org/result'}]},
  } };
  const early = Readable.from(['data: '+JSON.stringify(completedSearch)+'\n']);
  assert.deepEqual(await readDshCodexSearch(early), {
    sources:[{title:'example.org',url:'https://example.org/result',snippet:''}],
  });
});

test('Codex API quota keeps numeric windows separate across imported accounts and isolates a failed account', async () => {
  const accounts = [
    { id: 'first', username: 'first@example.test', accessToken: 'test-only-first' },
    { id: 'second', accessToken: 'test-only-second' }
  ];
  const reads = [];
  const owner = codexSubscriptionServices({
    importedAccounts: async () => accounts,
    readQuota: async account => {
      reads.push(account);
      if (account === accounts[0]) throw Error('upstream unauthorized');
      return normalizeDshCodexQuota({
        email: 'private@example.test',
        rate_limit: {
          primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_at: 1796698800 },
          secondary_window: { used_percent: 25, limit_window_seconds: 604800 }
        },
        additional_rate_limits: [null, {
          metered_feature: 'review',
          limit_name: 'Code review',
          rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 604800 } }
        }]
      });
    }
  });
  const [operation] = createVoiceAssistantOperations({ codexSubscriptionQuota: owner.quota }, run => run())
    .filter(item => item.contract.operationId === 'manager.model-services.codex-subscription-quota.read');
  const request = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8000' } };
  const denied = await operation.handler({ request: { ...request, headers: { ...request.headers, origin: 'https://other.example.test' } } });
  assert.equal(denied.status, 403);
  assert.equal(reads.length, 0);
  const reply = await operation.handler({ request });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(reads, accounts);
  assert.deepEqual(reply.body.data.accounts, [
    { number: 1, id: 'first', username: 'first@example.test', buckets: [], unavailable: true },
    { number: 2, id: 'second', username: null, buckets: [
      { id: 'codex', name: null, windows: [
        { remainingPercent: 0, durationMinutes: 300, resetsAt: new Date(1796698800 * 1000).toISOString() },
        { remainingPercent: 75, durationMinutes: 10080, resetsAt: null }
      ] },
      { id: 'review', name: 'Code review', windows: [
        { remainingPercent: 90, durationMinutes: 10080, resetsAt: null }
      ] }
    ] }
  ]);
});
