import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import test, { type TestContext } from 'node:test';
import { createMailAuthorization } from './authorization.js';

function fixture(t: TestContext) {
  const manager = { access: () => true, readOnly: false };
  const lifetime = new AbortController();
  const [operation] = createMailAuthorization(manager, lifetime.signal);
  const config = { text: '{}' };
  const reads = t.mock.method(fs, 'readFile', async () => config.text);
  const servers = t.mock.method(http, 'createServer', () => { throw new Error('Unexpected OAuth challenge'); });
  syncBuiltinESMExports();
  t.after(() => {
    lifetime.abort();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    assert.equal(servers.mock.callCount(), 0);
  });
  const call = (body: object) => operation.handler({ body } as Parameters<typeof operation.handler>[0]);
  return { manager, lifetime, config, reads, call };
}

test('查询邮箱授权方式只返回可用性，不需要邮箱、不创建挑战，读取最新配置', async t => {
  const { call, config, reads } = fixture(t);
  const cases: [string, boolean, boolean][] = [
    ['{}', false, false],
    ['{"google":{"clientId":"test","clientSecret":"fixture"}}', true, false],
    ['{"google":{"clientId":"test","clientSecret":" "},"microsoft":{"clientId":"test"}}', false, true],
    ['{"google":{"clientId":"test","clientSecret":"fixture"},"microsoft":{"clientId":"test"}}', true, true],
    ['invalid', false, false]
  ];
  for (const [text, google, microsoft] of cases) {
    config.text = text;
    assert.deepEqual(await call({ action: 'availability' }), {
      status: 200, body: { code: 0, data: { google, microsoft } }
    });
  }
  assert.equal(reads.mock.callCount(), cases.length);
});

test('无访问权限、只读或已退役的邮件插件不读取授权配置', async t => {
  const { call, manager, lifetime, reads } = fixture(t);
  const check = async () => assert.equal((await call({ action: 'availability' })).status, 403);
  manager.access = () => false;
  await check();
  manager.access = () => true;
  manager.readOnly = true;
  await check();
  manager.readOnly = false;
  lifetime.abort();
  await check();
  assert.equal(reads.mock.callCount(), 0);
});

test('发起授权前阻止服务商错配，允许自定义域名选择 Google 或 Microsoft', async t => {
  const { call, reads } = fixture(t);
  const start = (provider: string, username: string) => call({ action: 'start', provider, username });
  for (const [provider, username] of [
    ['google', 'me@QQ.COM'], ['microsoft', 'me@qq.com'], ['google', 'me@outlook.com'],
    ['microsoft', 'me@gmail.com'], ['google', 'invalid'], ['unknown', 'me@company.example']
  ]) assert.equal((await start(provider, username)).status, 400);
  assert.equal(reads.mock.callCount(), 0);
  for (const [provider, username] of [
    ['google', 'me@gmail.com'], ['microsoft', 'me@outlook.com'],
    ['google', 'me@company.example'], ['microsoft', 'me@company.example']
  ]) assert.deepEqual(await start(provider, username), {
    status: 200, body: { code: 0, data: { state: 'unconfigured' } }
  });
});
