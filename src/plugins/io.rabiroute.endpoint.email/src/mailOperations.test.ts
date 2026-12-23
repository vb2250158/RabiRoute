import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createMailboxOperations } from './mailOperations.js';
import { createSharedPoll, sealMailbox, openMailbox } from './sharedAccess.js';
import type { MailRoute, MailResult, searchMailbox } from './mailReader.js';
import type { ApiOperationDefinition } from '@rabiroute/host-api/manager/apiOperationContract';
import { ManagerPluginRouteRegistry } from '../../../manager/managerPluginRouteRegistry.js';
import { runUnifiedSearch, parseSearchQuery } from '../../../manager/unifiedSearch.js';

const name = 'reader@example.invalid';
const item = { uid: 71, from: 'me@example.invalid', to: name, subject: 'Archive', date: 1700000000, unread: true };
function fixture(providerSearch?: typeof searchMailbox) {
  const lifetime = new AbortController();
  const manager = { access: () => true, readOnly: false };
  const definition = { id: 'demo', emailUsername: name, messageAdapters: ['email'], agentRoleId: 'test' } as MailRoute;
  const status = { messageAdapters: { email: { account: name, authenticated: true, readOnly: false } } };
  let calls = 0;
  const operations = createMailboxOperations(manager, lifetime.signal, () => [{ definition, status }], async (_, query): Promise<MailResult> => {
    calls++;
    const info = { folder: 'INBOX', uidValidity: 42 };
    if (query.action === 'folders') return { folders: [{ id: 'INBOX', name: 'Inbox' }] };
    if (query.action === 'read') return { ...info, message: { ...item, text: 'Only in the body' } };
    return { ...info, items: [item], total: 1 };
  }, async ({ account }) => ({ account, expired: false, emails: [] }), async () => 'protected', providerSearch);
  function run(action: string, values = {}, index = 0) {
    return operations[index]!.handler({ body: { account: name, routeId: 'demo', action, ...values }, query: values,
      request: {}, url: new URL('http://localhost/') } as Parameters<ApiOperationDefinition['handler']>[0]);
  }
  function search(agent?: string) {
    const lanes = operations[1]!.searchLanes!({ request: {} as never, roles: [] });
    return lanes[0]?.read({ signal: lifetime.signal, query: { kinds: [], agent }, position: 0 } as never);
  }
  return { lifetime, manager, definition, status, operations, run, search, calls: () => calls };
}

test('Agent 和界面共用只读文件夹、列表和正文，账号、页码和权限不匹配时先拒绝', async () => {
  const f = fixture();
  assert.deepEqual((await f.run('accounts')).body, { code: 0, data: { accounts: [{ routeId: 'demo', account: name, readOnly: false }] } });
  assert.equal((await f.run('folders')).status, 200);
  assert.equal((await f.run('list', { limit: 20 })).status, 200);
  assert.equal((await f.run('read', { uid: 71, uidValidity: 42 })).status, 200);
  for (const body of [{ limit: 999 }, { beforeUid: 1 }, { folder: 'X\r\n' }]) {
    assert.equal((await f.run('list', body)).status, 400);
  }
  assert.equal((await f.run('read', { uid: -1, uidValidity: 42 })).status, 400);
  assert.equal((await f.run('search', { q: 'bad\r\n' })).status, 400);
  assert.equal((await f.run('search')).status, 400);
  assert.equal((await f.run('folders', { account: 'other@example.invalid' })).status, 409);
  f.definition.messageAdaptersDisabled = ['email'];
  assert.equal((await f.run('list')).status, 409);
  f.manager.access = () => false;
  assert.equal((await f.run('accounts')).status, 403);
  assert.equal(f.calls(), 3);
});

test('仅单选邮件时请求邮箱全文检索，正文命中可打开，失败显式报告覆盖缺口', async t => {
  let requests = 0;
  const f = fixture(async (_, terms, match) => {
    ++requests;
    assert.deepEqual(terms, ['needle']);
    assert.equal(match, 'any');
    return { pages: ['INBOX', 'Sent'].map(folder => ({ folder, uidValidity: 42, total: 1, items: [item] })),
      complete: requests === 1 };
  });
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations('mailbox-test', f.operations);
  t.after(() => registration.dispose());
  const snapshot = registry.catalogSnapshot();
  async function lookup(params: string) {
    const request = { url: '/api/search?' + params } as never;
    const lanes = registry.searchLanes({ request, roles: [] }, snapshot);
    const query = parseSearchQuery(new URLSearchParams(params), snapshot);
    return (await runUnifiedSearch({ query, snapshot, lanes })).body.data;
  }
  await lookup('q=private');
  await lookup('scope=all&q=private');
  assert.equal(requests, 0);
  const data = await lookup('scope=email&q=needle');
  assert.equal(requests, 1);
  assert.deepEqual(data.items.map(hit => hit.origin.folder).sort(), ['INBOX', 'Sent']);
  assert.equal(data.items.every(hit => hit.detailUrl.startsWith('/api/message/email/item?')), true);
  assert.doesNotMatch(JSON.stringify(data), /MAIL_SEARCH_PARTIAL/);
  const mixed = await lookup('scope=all&q=NEEDLE');
  assert.deepEqual(mixed.items.map(hit => hit.origin.folder).sort(), ['INBOX', 'Sent']);
  assert.equal(mixed.coverage.state, 'partial');
  assert.equal((await lookup('scope=all&q=need')).items.length, 0);
  assert.equal(requests, 1);
  assert.match(JSON.stringify(await lookup('scope=email&q=needle')), /MAIL_SEARCH_PARTIAL/);
  assert.equal((await lookup('scope=all&q=needle')).items.length, 0);
  assert.equal((await f.run('search', { q: 'needle', folder: 'Sent' })).status, 200);
});

test('统一搜索可读原信，角色过滤、地址变化与退役会阻止旧引用', async () => {
  const f = fixture();
  assert.equal((await f.search('other'))?.items.length, 0);
  assert.equal(f.calls(), 0);
  const result = await f.search('test');
  const hit = result!.items[0]!;
  assert.equal(hit.label, item.subject);
  assert.equal(hit.source, 'email');
  assert.equal(hit.kind, 'email-message');
  const params = Object.fromEntries(new URL(hit.detailUrl, 'http://localhost/').searchParams);
  assert.equal((await f.run('', params, 1)).status, 200);
  const afterRead = (await f.search())!.items[0]!;
  assert.match(afterRead.searchText, /Only in the body/);
  assert.doesNotMatch(afterRead.excerpt, /Only in the body/);
  f.definition.emailUsername = 'other@example.invalid';
  assert.equal((await f.run('', params, 1)).status, 409);
  assert.equal(f.search(), undefined);
  f.lifetime.abort();
  assert.equal((await f.run('accounts')).status, 403);
});

test('分享连接验证后只返回保护后的引用，不在响应中回传令牌或邮件', async () => {
  const f = fixture();
  const token = randomBytes(32).toString('hex');
  const reply = await f.run('', { token }, 2);
  assert.deepEqual(reply.body, { code: 0, data: { account: name, ref: 'protected', expired: false } });
  assert.equal((await f.run('', { token: 'bad' }, 2)).status, 400);
  f.manager.readOnly = true;
  assert.equal((await f.run('', { token }, 2)).status, 403);
});

test('Rabi 搜索目录注册邮件、按关键字检索并用原始详情地址读取同一封邮件', async t => {
  const f = fixture();
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations('mailbox-test', f.operations);
  t.after(() => registration.dispose());
  const snapshot = registry.catalogSnapshot();
  const lanes = registry.searchLanes({ request: { url: '/api/search' } as never, roles: [] }, snapshot);
  const query = parseSearchQuery(new URLSearchParams('scope=email&q=Archive'), snapshot);
  const result = await runUnifiedSearch({ query, snapshot, lanes });
  const hit = result.body.data.items.find(row => row.source === 'email');
  assert.ok(hit);
  assert.equal(hit.label, 'Archive');
  const detail = new URL(hit.detailUrl, 'http://localhost');
  assert.equal(detail.pathname, f.operations[1]!.contract.pathTemplate);
  assert.equal((await f.run('', Object.fromEntries(detail.searchParams), 1)).status, 200);
});

test('分享账号密封后校验归属，首次定位时不投递旧邮件，后续只处理新邮件一次', async () => {
  const access = { account: name, token: randomBytes(32).toString('hex') };
  const ref = await sealMailbox(access);
  assert.ok(!ref.includes(access.token));
  assert.deepEqual(await openMailbox(ref, name), access);
  await assert.rejects(openMailbox(ref, 'wrong@example.invalid'));
  let count = 0;
  const poll = createSharedPoll(name, ref, new AbortController().signal, async () => {
    const ids = count++ ? [73, 72, 71] : [71];
    return { account: name, expired: false, emails: ids.map(uid => ({
      ...item, uid, subject: String(uid), text: 'mail', createdAt: '2026-01-01T01:02:03Z'
    })) };
  });
  assert.equal((await poll()).messages.length, 0);
  assert.deepEqual((await poll()).messages.map(row => row.subject), ['72', '73']);
  assert.equal((await poll()).messages.length, 0);
});
