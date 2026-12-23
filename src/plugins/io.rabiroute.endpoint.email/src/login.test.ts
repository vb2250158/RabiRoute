import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { availableProviders, loginMethods, loginSettings, mailbox } from './login.js';
import { mailProfile, profiles } from './providers.js';

const enabled = { google: true, microsoft: true };

test('QQ 号补全地址，QQ 与 Foxmail 默认在腾讯网页登录，只有客户端授权码能配置收发', () => {
  const account = mailbox(' 12345678 ');
  assert.equal(account, '12345678@qq.com');
  assert.equal(mailbox('12345678@company.example'), '12345678@company.example');
  for (const address of [account, 'user@QQ.COM', 'user@foxmail.com']) {
    assert.deepEqual(loginMethods(address, enabled), ['web', 'code']);
    assert.deepEqual(availableProviders(address, enabled), []);
    assert.equal(loginSettings(address, 'web', 'abcdefghijklmnop'), undefined);
    assert.equal(loginSettings(address, 'password', 'abcdefghijklmnop'), undefined);
    assert.equal(loginSettings(address, 'code', 'short'), undefined);
    const fields = loginSettings(address, 'code', 'abcd efgh ijkl mnop');
    assert.equal(fields?.emailUsername, address);
    assert.equal(fields?.emailPassword, 'abcdefghijklmnop');
    assert.equal(fields?.emailOAuthRef, '');
    assert.equal(fields?.emailSmtpHost, 'smtp.qq.com');
    assert.equal(fields?.emailImapHost, 'imap.qq.com');
  }
});

test('官方授权只显示可用的匹配服务，未知域名可主动选择', () => {
  assert.deepEqual(loginMethods('u@gmail.com'), ['code', 'oauth']);
  assert.deepEqual(loginMethods('u@gmail.com', enabled), ['oauth', 'code']);
  assert.deepEqual(availableProviders('u@gmail.com', enabled), ['google']);
  assert.deepEqual(availableProviders('u@live.com', enabled), ['microsoft']);
  assert.deepEqual(availableProviders('u@live.com', { ...enabled, microsoft: false }), []);
  assert.deepEqual(availableProviders('u@school.example', enabled), ['google', 'microsoft']);
  assert.deepEqual(availableProviders('partial', enabled), []);
  assert.deepEqual(loginMethods('u@outlook.com'), ['oauth']);
  assert.equal(loginSettings('u@outlook.com', 'code', 'secret', mailProfile('u@outlook.com')!.settings), undefined);
  assert.equal(loginSettings('u@gmail.com', 'oauth', 'secret'), undefined);
});

test('账号密码保留空格，未知域名需要手动配置，自动匹配覆盖所有内置域名', () => {
  const password = ' ' + crypto.randomUUID() + ' ';
  const fields = loginSettings('user@gmx.com', 'password', password);
  assert.equal(fields?.emailPassword, password);
  assert.equal(loginSettings('u@private.example', 'password', password), undefined);
  assert.equal(loginSettings('u@private.example', 'password', password, mailProfile('u@gmx.com')!.settings)?.emailPassword, password);
  for (const row of profiles) {
    for (const domain of row.domains) {
      assert.equal(mailProfile('u@' + domain), row);
      if (row.kind !== 'google' && row.kind !== 'microsoft') assert.deepEqual(availableProviders('u@' + domain, enabled), []);
    }
  }
});
