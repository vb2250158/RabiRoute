import assert from 'node:assert/strict';
import test from 'node:test';
import { grokSubscriptionServices, normalizeGrokQuota } from './src/grok-subscription-services.mjs';
import { readOpenCodeGoQuota } from './src/opencode-go.mjs';
import { normalizeWorkBuddyQuota, workBuddyHttpServices } from './src/workbuddy-http-services.mjs';
import { createVoiceAssistantOperations } from './src/operations.mjs';
import { mediaQuotaReader } from './src/media-provider-quota.mjs';

test('AutoDL wallet converts the developer API units and preserves an empty balance', async () => {
  const env = { RABIROUTE_AUTODL_DEVELOPER_TOKEN: 'fixture-token' };
  assert.equal(mediaQuotaReader('autodl-comfyui', {}, {}), undefined);
  const quota = mediaQuotaReader('autodl-comfyui', {}, env, async (url, options) => {
    assert.equal(url, 'https://api.autodl.com/api/v1/dev/wallet/balance');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'fixture-token');
    return Response.json({ code: 'Success', data: { assets: 0, voucher_balance: 1000 } });
  });
  assert.deepEqual(await quota.read(), { buckets: [], credits: [{ remaining: 0, resetsAt: null, unit: 'cny' }] });
});

test('AutoDL wallet distinguishes rejected credentials from an unavailable balance on HTTP 200', async () => {
  const env = { RABIROUTE_AUTODL_DEVELOPER_TOKEN: 'fixture-token' };
  for (const [code, message] of [['AuthorizeFailed', 'MODEL_SERVICE_MEDIA_SIGNIN_REQUIRED'], ['Busy', 'MODEL_SERVICE_PROVIDER_QUOTA_UNAVAILABLE']]) {
    const quota = mediaQuotaReader('autodl-comfyui', {}, env, async () => Response.json({ code, msg: 'private', data: null }));
    await assert.rejects(quota.read(), { message });
  }
});

test('Volcengine separately signs the account balance and selected active TTS resource packs', async () => {
  const env = { RABIROUTE_VOLCENGINE_ACCESS_KEY_ID: 'fixture-access', RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY: 'fixture-secret',
    RABIROUTE_VOLCENGINE_SPEECH_PROJECT: 'speech-fixture' };
  const matching = { ResourceID: 'seed-tts-2.0', State: 'active', Expires: '2027-01-02T00:00:00Z',
    Harvest: { Unit: '字数', PurchasedAmount: 100000, CurrentUsage: 5900 } };
  const quota = mediaQuotaReader('volcengine', { resourceId: 'seed-tts-2.0' }, env, async (url, options) => {
    if (url === 'https://open.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01') {
      assert.equal(options.method,'POST');
      assert.equal(options.redirect,'error');
      assert.equal(options.body,'{}');
      assert.match(options.headers.authorization,/fixture-access\/20261209\/cn-beijing\/billing\/request/);
      return Response.json({Result:{AvailableBalance:'35.25',CashBalance:'123',AccountID:42}});
    }
    assert.equal(url, 'https://open.volcengineapi.com/?Action=ResourcePacksStatus&Version=2025-05-20');
    assert.equal(options.headers['x-date'], '20261209T124000Z');
    assert.match(options.headers.authorization, /^HMAC-SHA256 Credential=fixture-access\/20261209\/cn-beijing\/speech_saas_prod\/request, SignedHeaders=host;x-content-sha256;x-date, Signature=[a-f0-9]{64}$/);
    assert.doesNotMatch(options.headers.authorization, /fixture-secret/);
    assert.deepEqual(JSON.parse(options.body), { ProjectName: 'speech-fixture', ResourceIDs: ['seed-tts-2.0'],
      Types: ['prepaid'], PageSize: 20, PageNumber: 1 });
    return Response.json({ Result: { Packs: [matching, { ...matching, ResourceID: 'other' },
      { ...matching, Expires: '2026-12-08T00:00:00Z' }], TotalCount: 3 } });
  }, () => Date.parse('2026-12-09T12:40:00Z'));
  assert.deepEqual(await quota.read(), { buckets: [], credits: [{remaining:35.25,unit:'cny',resetsAt:null},{ remaining: 94100, resetsAt: null,
    unit: 'characters', expiresAt: '2027-01-02T00:00:00.000Z' }] });
});

test('OpenCode Go reads usage using the selected key and displays each reported window', async () => {
  const buckets = await readOpenCodeGoQuota('fixture-key', undefined, async (url, options) => {
    assert.equal(url, 'https://opencode.ai/zen/go/v1/usage');
    assert.equal(options.headers.authorization, 'Bearer fixture-key');
    return Response.json({ usage: {
      rolling: { percent: 25, resetsAt: '2026-12-09T10:00:00Z' },
      weeklyUsage: { usagePercent: 100 },
      monthly: { usage_percent: 10 },
    } });
  });
  assert.deepEqual(buckets[0].windows.map(window => window.remainingPercent), [75, 0, 90]);
  assert.equal(buckets[0].windows[0].resetsAt, '2026-12-09T10:00:00.000Z');
});

test('Grok billing supports current and legacy credit windows without inventing a balance', async () => {
  const accounts = [{ id: 'a' }, { id: 'b' }];
  const services = grokSubscriptionServices({ importedAccounts: async () => accounts,
    request: async (_, url, account, _signal, consume, _body, headers) => {
      assert.equal(url, 'https://cli-chat-proxy.grok.com/v1/billing?format=credits');
      assert.equal(headers['x-xai-token-auth'], 'xai-grok-cli');
      if (account === accounts[0]) throw Error('unavailable');
      return consume((await import('node:stream')).Readable.from([JSON.stringify({
        config: { creditUsagePercent: 20, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-12-13T00:00:00Z' } },
      })]));
    },
  });
  const { accounts: results } = await services.quota();
  assert.equal(results[0].unavailable, true);
  assert.deepEqual(results[1].buckets[0].windows, [
    { remainingPercent: 80, durationMinutes: 10080, resetsAt: '2026-12-13T00:00:00.000Z' },
  ]);
  assert.equal(normalizeGrokQuota({ config: { monthlyLimit: { val: 50 }, used: { val: 25 } } })[0].windows[0].remainingPercent, 50);
  assert.deepEqual(normalizeGrokQuota({ config: { monthlyLimit: { val: 50 } } }), []);
});

test('WorkBuddy credits keep precise cycle balances and omit expired gifts', async () => {
  const now = Date.parse('2026-12-09T02:00:00Z');
  const data = { Response: { Data: { Accounts: [
    { CapacityType: 4, CycleCapacityRemainPrecise: '96.61', CapacityRemain: 200, CycleEndTime: '2026-12-31 23:59:59' },
    { CapacityType: 1, CapacityRemain: 500, ExpiredTime: '2026-12-01 00:00:00' },
  ] } } };
  assert.deepEqual(normalizeWorkBuddyQuota(data, false, now),
    [{ remaining: 96.61, resetsAt: '2026-12-31T16:00:00.000Z' }]);
  const owner = workBuddyHttpServices({
    resolveDesktopAuthorization: async () => ({ id: 'u', enterpriseId: 'e', accessToken: 'fixture' }),
    fetcher: async (url, options) => {
      assert.equal(url, 'https://www.codebuddy.cn/billing/meter/get-enterprise-user-usage');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers['x-enterprise-id'], 'e');
      return Response.json({ code: 0, data: { limitNum: 1000, credit: 100, cycleResetTime: '2027-01-01 00:00:00' } });
    },
  });
  assert.deepEqual((await owner.quota()).accounts[0].credits,
    [{ remaining: 900, resetsAt: '2026-12-31T16:00:00.000Z' }]);
});

test('provider quota runs behind the local model settings authorization and targets the requested connection', async () => {
  const owner = { modelProviderQuota: async (...args) => {
    assert.deepEqual(args.slice(0, 2), ['opencode-go', 'go-id']);
    return { accounts: [] };
  } };
  const operation = createVoiceAssistantOperations(owner, run => run())
    .find(item => item.contract.operationId === 'manager.model-services.provider-quota.read');
  const query = { provider: 'opencode-go', connectionId: 'go-id' };
  const request = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:8000' } };
  assert.equal((await operation.handler({ request: { ...request, headers: { ...request.headers, origin: 'https://other.example.test' } }, query })).status, 403);
  const result = await operation.handler({ request, query });
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
});
