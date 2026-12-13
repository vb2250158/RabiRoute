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
  const events = (...rows) => Readable.from(rows.map(row => `data: ${JSON.stringify(row)}\n\n`));
  const completed = { type:'response.completed', response:{output:[completedSearch.item,message], usage:{input_tokens:27,output_tokens:12}} };
  const usage = [];
  const answer = await readDshCodexSearch(events(completedSearch, {type:'response.output_item.done',item:message}, completed), sample => usage.push(sample));
  assert.equal(answer.summary, '摘要');
  assert.deepEqual(answer.sources, [
    {title:'Official',url:'https://example.org/source',snippet:''},
    {title:'example.org',url:'https://example.org/result',snippet:''},
  ]);
  assert.deepEqual(usage.map(row=>row.outputTokens), [12]);
  await assert.rejects(readDshCodexSearch(events(completedSearch,{type:'response.incomplete'})), /SEARCH_UNCONFIRMED/);
  await assert.rejects(readDshCodexSearch(events(completedSearch)), /SEARCH_UNCONFIRMED/);
  await assert.rejects(readDshCodexSearch(stream([completedSearch.item])), /SEARCH_UNCONFIRMED/);

  const limit = {type:'response.failed', response:{error:{code:'usage_limit_reached'}}};
  await assert.rejects(readDshCodexSearch(Readable.from(['data: '+JSON.stringify(limit)+'\n'])), {
    message:'MODEL_SERVICE_CODEX_RATE_LIMITED',
  });
});

test('Codex search lists a stable service per model and switches only among its authorized accounts', async () => {
  const model = 'gpt-6-luna';
  const rateLimited = 'MODEL_SERVICE_CODEX_RATE_LIMITED';
  let accounts = ['first', 'second', 'third'].map(id => ({id, models:[{id:model, name:'Luna'}]}));
  const attempts = [];
  const service = codexSubscriptionServices({
    importedAccounts: async () => accounts,
    discoverModels: async () => [],
    searchAccount: async ({id}, selectedModel, query) => {
      attempts.push({id, selectedModel, query});
      if (id === 'first') throw Error(rateLimited);
      if (id === 'third') throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
      return {sources:[{url:'https://example.org/'}]};
    },
  });
  const [first, second, third] = await service.listSearch(() => true, false);
  const [pool, ...duplicates] = await service.listSearch(() => true, true);
  assert.deepEqual(duplicates, []);
  assert.deepEqual(pool.aliases, [first.id, second.id, third.id]);
  assert.equal(await service.searchPool(pool, 'query', undefined).then(result => result.model), model);
  assert.deepEqual(attempts.map(attempt => attempt.id), ['first', 'second']);
  attempts.length = 0;
  await service.searchPool(pool, 'query', undefined);
  assert.deepEqual(attempts.map(attempt => attempt.id), ['second']);

  const [restricted] = await service.listSearch((kind, id) => id === 'api:' + first.id ||
    (kind === 'llm' && id === 'api:' + second.id), true);
  assert.equal(restricted.id, pool.id);
  assert.deepEqual(restricted.aliases, [first.id]);
  attempts.length = 0;
  await assert.rejects(service.searchPool(restricted, 'query', undefined), {message:rateLimited});
  assert.deepEqual(attempts, []);

  accounts = [accounts[2], accounts[1]];
  service.invalidate();
  const [updated] = await service.listSearch(() => true, true);
  assert.equal(updated.id, pool.id);
  assert.deepEqual(updated.aliases, [third.id, second.id]);
  await service.searchPool(updated, 'query', undefined);
  assert.deepEqual(attempts.map(attempt => attempt.id), ['third', 'second']);
});

test('Codex search stops on cancellation or an unclassified provider failure', async () => {
  const model = 'gpt-6-luna';
  const accounts = ['first', 'second'].map(id => ({id, models:[{id:model, name:'Luna'}]}));
  const attempts = [];
  const cancelled = new AbortController();
  const service = codexSubscriptionServices({
    importedAccounts: async () => accounts,
    discoverModels: async () => [],
    searchAccount: async ({id}, _, query) => {
      attempts.push(id);
      if (query === 'cancel') cancelled.abort();
      throw Error(query === 'cancel' ? 'MODEL_SERVICE_CODEX_RATE_LIMITED' : 'MODEL_SERVICE_CODEX_SEARCH_UNCONFIRMED');
    },
  });
  const [pool] = await service.listSearch(() => true, true);
  await assert.rejects(service.searchPool(pool, 'failure'), {message:'MODEL_SERVICE_CODEX_SEARCH_UNCONFIRMED'});
  await assert.rejects(service.searchPool(pool, 'cancel', cancelled.signal), {name:'AbortError'});
  assert.deepEqual(attempts, ['first', 'first']);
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
