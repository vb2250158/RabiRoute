import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyMessageServiceLocation } from '../src/roleScopedNavigation';
import {
  messageInstanceKey, messageInstanceState, resolveHistoryTarget,
} from '../../src/plugins/io.rabiroute.manager.persona/web/persona/messageServiceSelection';

const first = { gatewayId: 'one', adapter: 'napcat', instanceId: 'same', name: 'Demo' };
const second = { ...first, instanceId: 'other' };
const third = { ...first, gatewayId: 'two' };
const mail = { ...first, adapter: 'mail' };
const items = [first, second, third, mail];

test('old QQ sign-in bookmarks restore exactly the requested local account without entering role settings', () => {
  for (const link of [
    { path: '/routes/one/adapters', params: { id: 'one' }, query: { qqLogin: 'other' } },
    { path: '/roles/demo/config', params: { roleId: 'demo' }, query: { tab: 'messages', route: 'one', qqLogin: 'other', source: 'peer' } }
  ] as const) {
    const target = legacyMessageServiceLocation(link)!;
    assert.equal(target.path, '/message-services');
    assert.deepEqual(target.query, { gatewayId: 'one', adapter: 'napcat', instanceId: 'other' });
    assert.equal(resolveHistoryTarget(items, target.query), second);
  }
  for (const qqLogin of [null, '', ['same', 'other'], 'gone']) {
    const target = legacyMessageServiceLocation({ path: '/routes/two/adapters', params: { id: 'two' }, query: { qqLogin } })!;
    assert.equal(resolveHistoryTarget(items, target.query), null);
  }
});

test('role-prefixed service bookmarks retain the account but never change the selected role or source', () => {
  const query = { gatewayId: 'two', instanceId: 'same', adapter: 'napcat' };
  for (const path of ['/roles/message-services', '/roles/demo/message-services']) {
    const link = legacyMessageServiceLocation({ path, params: {}, query: { ...query, source: 'peer' } })!;
    assert.deepEqual(link, { path: '/message-services', query });
    assert.equal(resolveHistoryTarget(items, link.query), third);
  }
  for (const path of ['/message-services', '/roles/demo/message-history', '/roles/demo/config', '/routes/one/adapters']) {
    assert.equal(legacyMessageServiceLocation({ path, params: {}, query: { tab: 'messages' } }), undefined);
  }
});

test('message service overview retains the full route, adapter and account identity', () => {
  assert.equal(new Set(items.map(messageInstanceKey)).size, items.length);
  assert.equal(resolveHistoryTarget(items, {}), undefined);
  assert.equal(resolveHistoryTarget(items, { gatewayId: 'one', adapter: 'napcat', instanceId: 'other' }), second);
  assert.equal(resolveHistoryTarget(items, { gatewayId: 'two', adapter: 'napcat' }), third);
  assert.equal(resolveHistoryTarget(items, { routeId: 'one', adapter: 'mail', instanceId: 'same' }), mail);
});

test('missing, duplicate or conflicting account selectors never fall through to the first account', () => {
  for (const query of [
    { adapter: 'napcat' }, { gatewayId: 'one' }, { gatewayId: 'one', adapter: 'napcat' },
    { ...third, instanceId: null }, { ...third, instanceId: ['same'] }, { ...first, routeId: 'two' },
    { ...third, gatewayId: ['two'] }, { ...third, instanceId: 'missing' }, { ...third, adapter: 'other' },
  ]) assert.equal(resolveHistoryTarget(items, query), null);
  assert.equal(resolveHistoryTarget([...items, third], third), null);
});

test('a shared QQ gateway reports each account using the exact route and ID, with no fallback to another account', () => {
  const runtime = { id: 'one', running: true, gatewayStatus: {
    napcatInstances: [
      { routeId: 'two', id: 'same', loggedIn: true },
      { routeId: 'one', id: 'same', loggedIn: false, connected: true },
      { routeId: 'one', id: 'other', loggedIn: true, connected: true },
    ], napcat: { loggedIn: true },
  } };
  assert.equal(messageInstanceState(first, runtime), '尚未登录');
  assert.equal(messageInstanceState(second, runtime), '已登录');
  assert.equal(messageInstanceState(third, runtime), '状态未知');
  assert.equal(messageInstanceState({ ...first, instanceId: 'removed' }, runtime), '状态未知');
  assert.equal(messageInstanceState(second, { ...runtime, enabled: false }), '已停用');
});

test('a running gateway alone cannot claim an account is online', () => {
  const runtime = { id: 'one', running: true, gatewayStatus: { messageAdapters: { mail: { connected: true } } } };
  assert.equal(messageInstanceState(mail, runtime), '状态未知');
  assert.equal(messageInstanceState({ ...mail, acceptsLegacyInstance: true }, runtime), '已连接');
  assert.equal(messageInstanceState({ ...mail, instanceId: undefined }, runtime), '已连接');
  assert.equal(messageInstanceState(mail, { ...runtime, running: false }), '未连接');
  assert.equal(messageInstanceState(mail, { id: 'one', running: true }), '状态未知');
});
