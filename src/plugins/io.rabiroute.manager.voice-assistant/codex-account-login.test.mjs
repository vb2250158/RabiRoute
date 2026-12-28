import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { startCodexLogin } from './src/codex-account-login.mjs';

const failed = { message: 'MODEL_SERVICE_CODEX_LOGIN_FAILED' };
const unavailable = { message: 'MODEL_SERVICE_CODEX_CLI_UNAVAILABLE' };
const device = {
  type: 'chatgptDeviceCode', loginId: 'test-login', userCode: 'ABCD-12345',
  verificationUrl: 'https://auth.openai.com/codex/device',
};
const authorize = 'https://auth.openai.com/oauth/authorize';
const authUrl = redirect => authorize + '?state=fixture&redirect_uri=' + encodeURIComponent(redirect);
const browser = {
  type: 'chatgpt', loginId: 'test-login', authUrl: authUrl('http://127.0.0.1:1455/auth/callback'),
};
const token = claims => 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test';
const exp = Math.floor(Date.now() / 1000) + 3600;
const access = token({ exp, 'https://api.openai.com/auth': { chatgpt_account_id: 'account-1', chatgpt_plan_type: 'plus' } });
const tokens = {
  access_token: access, refresh_token: 'private-refresh', id_token: token({ email: 'test@example.invalid' }),
  account_id: 'account-1',
};

function fixture({ wrongHome, response = browser, silent } = {}) {
  const calls = [];
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const reply = packet => child.stdout.write(JSON.stringify(packet) + '\n');
  const complete = (success, loginId = response.loginId) =>
    reply({ method: 'account/login/completed', params: { loginId, success, error: success ? null : 'sensitive information' } });
  const state = {
    calls, complete, child,
    save(contents) { writeFileSync(join(state.cwd, 'auth.json'), contents); },
    locate: async id => id === 'codex' && { executable: 'codex', prefix: [] },
    proxyFor: async url => { state.proxyTarget = url; return 'http://localhost:3128'; },
    spawnProcess(executable, args, options) {
      Object.assign(state, { executable, args, ...options, before: readdirSync(options.cwd) });
      child.stdin.on('data', chunk => {
        const request = JSON.parse(chunk);
        calls.push(request);
        if (request.id === 1) reply({ id: 1, result: { codexHome: wrongHome ? 'other' : options.cwd } });
        if (request.id === 2 && !silent) reply({ id: 2, result: response });
      });
      child.stdin.on('finish', () => child.emit('close', 0));
      return child;
    },
  };
  return state;
}

test('Codex defaults to browser sign-in without a device code, DSH or existing credentials', async () => {
  const cli = fixture();
  const { completion, ...publicChallenge } = await startCodexLogin(cli);
  assert.deepEqual(publicChallenge, { verificationUrl: browser.authUrl });
  assert.equal(cli.proxyTarget, authorize);
  assert.deepEqual(cli.before, []);
  assert.equal(cli.env.CODEX_HOME, cli.cwd);
  assert.notEqual(cli.env.CODEX_HOME, process.env.CODEX_HOME);
  assert.equal(cli.env.HTTPS_PROXY, 'http://localhost:3128');
  assert.equal(cli.env.HTTP_PROXY, cli.env.HTTPS_PROXY);
  assert.equal(cli.env.NO_PROXY, undefined);
  assert.equal(cli.env.DSH_HOME, undefined);
  assert.equal(cli.env.OPENAI_API_KEY, undefined);
  assert.equal(cli.env.CODEX_ACCESS_TOKEN, undefined);
  assert.equal(cli.windowsHide, true);
  assert.deepEqual(cli.args, ['app-server', '-c', 'cli_auth_credentials_store="file"']);
  assert.deepEqual(cli.calls.map(r => r.method), ['initialize', 'initialized', 'account/login/start']);
  assert.deepEqual(cli.calls.at(-1).params, { type: 'chatgpt' });
  cli.complete(false, 'unrelated');
  cli.save(JSON.stringify({ tokens }));
  cli.complete(true);
  assert.deepEqual(await completion, {
    accountId: 'account-1', username: 'test@example.invalid', accessToken: access,
    refreshToken: 'private-refresh', idToken: tokens.id_token, expiresAt: exp * 1000, plan: 'plus',
  });
  assert.equal(existsSync(cli.cwd), false);
});

test('missing proxy blocks browser and device login before starting the CLI', async () => {
  for (const mode of ['browser', 'device']) {
    const cli = fixture();
    await assert.rejects(startCodexLogin({ ...cli, mode, proxyFor: async () => undefined }),
      { message: 'MODEL_SERVICE_CODEX_PROXY_REQUIRED' });
    assert.equal(cli.cwd, undefined);
  }
});

test('explicit device mode keeps cross-device sign-in available', async () => {
  const cli = fixture({ response: device });
  const { completion, ...publicChallenge } = await startCodexLogin({ ...cli, mode: 'device' });
  assert.equal(cli.proxyTarget, device.verificationUrl);
  assert.deepEqual(publicChallenge, { userCode: device.userCode, verificationUrl: device.verificationUrl });
  assert.deepEqual(cli.calls.at(-1).params, { type: 'chatgptDeviceCode' });
  cli.save(JSON.stringify({ tokens }));
  cli.complete(true);
  assert.equal((await completion).accountId, 'account-1');
  assert.equal(existsSync(cli.cwd), false);
});

test('browser sign-in rejects unexpected origins, missing or ambiguous callbacks and mode changes', async () => {
  for (const url of [
    browser.authUrl.replace('https:', 'http:'),
    browser.authUrl.replace('.com/', '.com.example.invalid/'),
    browser.authUrl.replace('/oauth/authorize', '/other'),
    authorize,
    authUrl('http://127.0.0.1.example.invalid:1455/auth/callback'),
    authUrl('http://localhost:1455/other'),
    browser.authUrl + '&redirect_uri=https://example.invalid',
  ]) {
    const cli = fixture({ response: { ...browser, authUrl: url } });
    await assert.rejects(startCodexLogin(cli), failed);
    assert.equal(existsSync(cli.cwd), false);
  }
  await assert.rejects(startCodexLogin(fixture({ response: device })), failed);
  await assert.rejects(startCodexLogin({ ...fixture(), mode: 'device' }), failed);
  await assert.rejects(startCodexLogin({ ...fixture(), mode: 'unknown' }), failed);
});

test('concurrent attempts have independent homes, cancellation waits for cleanup', async () => {
  const abort = new AbortController();
  const a = fixture(), b = fixture();
  const [one, two] = await Promise.all([startCodexLogin({ ...a, signal: abort.signal }), startCodexLogin(b)]);
  assert.notEqual(a.cwd, b.cwd);
  abort.abort();
  await assert.rejects(one.completion, failed);
  assert.deepEqual(a.calls.at(-1), { id: 3, method: 'account/login/cancel', params: { loginId: browser.loginId } });
  assert.equal(existsSync(a.cwd), false);
  assert.equal(existsSync(b.cwd), true);
  b.complete(false);
  await assert.rejects(two.completion, failed);
  assert.equal(existsSync(b.cwd), false);
});

test('missing CLI, mismatched home, invalid device URL and startup timeout fail closed', async () => {
  await assert.rejects(startCodexLogin({ locate: () => undefined }), unavailable);
  const mismatch = fixture({ wrongHome: true });
  await assert.rejects(startCodexLogin(mismatch), unavailable);
  assert.equal(mismatch.calls.length, 1);
  assert.equal(existsSync(mismatch.cwd), false);
  const unsafe = fixture({ response: { ...device, verificationUrl: 'https://auth.openai.com.example.invalid/' } });
  await assert.rejects(startCodexLogin({ ...unsafe, mode: 'device' }), failed);
  assert.equal(existsSync(unsafe.cwd), false);
  const silent = fixture({ silent: true });
  await assert.rejects(startCodexLogin({ ...silent, startTimeoutMs: 10 }), failed);
  assert.equal(existsSync(silent.cwd), false);
});

test('invalid or mismatched grants never escape in errors or leave a login file', async () => {
  for (const contents of [
    'private-auth-invalid-json',
    JSON.stringify({ tokens: { ...tokens, account_id: 'account-2' } }),
    JSON.stringify({ tokens: { ...tokens, access_token: token({ exp: 1 }) } }),
    JSON.stringify({ OPENAI_API_KEY: 'private-key' }),
  ]) {
    const cli = fixture();
    const session = await startCodexLogin(cli);
    cli.save(contents);
    cli.complete(true);
    await assert.rejects(session.completion, failed);
    assert.equal(existsSync(cli.cwd), false);
  }
});
