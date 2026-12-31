import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, getEventListeners } from 'node:events';
import os from 'node:os';
import { confirmAppleRelay, openAppleLogin } from './src/codex-apple-browser.mjs';

const expected = 'demo+apple@example.test';
const relay = 'demo@privaterelay.appleid.com';
const challenge = (redirect = 'http://localhost:1455/auth/callback') =>
  'https://auth.openai.com/oauth/authorize?state=private%2Bfixture&redirect_uri=' +
    encodeURIComponent(redirect) + '&scope=email+profile';
const unavailable = error => error.message === 'MODEL_SERVICE_LOGIN_BROWSER_UNAVAILABLE' && !error.cause;

// Stub every launch, including invalid inputs. Never pass the captured script
// to a PowerShell execution entry point, even when running on Windows.
function mockWindows(t, result, platform = 'win32') {
  t.mock.method(os, 'platform', () => platform);
  const calls = [];
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    const child = new EventEmitter();
    const call = { file, args, options, child, script: Buffer.from(args.at(-1), 'base64').toString('utf16le') };
    calls.push(call);
    child.exitCode = null;
    child.stdin = new EventEmitter();
    child.stdin.end = data => {
      call.input = Buffer.from(data, 'base64').toString('utf8');
      if (typeof result === 'function') result(child);
      else if (result !== undefined) queueMicrotask(() => {
        child.exitCode = result;
        child.emit('close', result);
      });
    };
    child.kill = () => {
      child.killed = true;
      queueMicrotask(() => child.emit('close', null));
    };
    return child;
  });
  return calls;
}

test('open passes the exact validated challenge only over stdin to a fixed shell-open script', async t => {
  const calls = mockWindows(t, 0);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const url = challenge('http://' + host + ':1455/auth/callback');
    await openAppleLogin(url);
    const { file, args, script, input, options } = calls.at(-1);
    assert.equal(input, url);
    assert.deepEqual(args, calls[0].args);
    assert.match(file, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    assert.ok(!script.includes('fixture') && !args.join('').includes('fixture'));
    assert.match(script, /UseShellExecute = \$true/);
    assert.match(script, /FileName = \$value/);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(options.stdio, ['pipe', 'ignore', 'ignore']);
  }
});

test('only the exact official origin, path and one loopback callback may open', async t => {
  const calls = mockWindows(t, 0);
  const good = challenge();
  for (const value of [
    null, {}, 'file:///a', good.replace('https:', 'http:'), good.replace('.com/', '.com.example.test/'),
    good.replace('/oauth/', '/other/'), good.replace('redirect_uri', 'missing'), good + '#',
    good + '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback',
    good + '&%72edirect_uri=other', good + '&REDIRECT_URI=other', good + '\r\n', good + '"',
    challenge('http://localhost:0/auth/callback'), challenge('http://localhost:65536/auth/callback'),
    challenge('http://127.0.0.1.example.test:1455/auth/callback'), challenge('http://localhost:1455/other'),
    challenge('http://localhost:1455/auth/callback?next=other'), challenge('http://localhost:1455/auth/callback\n'),
  ]) await assert.rejects(openAppleLogin(value), unavailable);
  assert.equal(calls.length, 0);
});

test('local approval only accepts an explicit Yes for the two displayed addresses, defaults to No', async t => {
  const calls = mockWindows(t, 10);
  assert.equal(await confirmAppleRelay(expected, relay), true);
  const [{ script, input, args }] = calls;
  assert.equal(input, expected + '\n' + relay);
  assert.ok(!script.includes(expected) && !script.includes(relay) && !args.join('').includes('@'));
  assert.match(script, /Popup\(\$message, 120,[^\n]+0x100 \+ 0x10000 \+ 0x40000\)/);
  assert.match(script, /\$answer -eq 6\) \{ exit 10 \}/);
  for (const [a, b] of [[expected + '\n', relay], [expected, relay + '.example.test'], [expected, 'a@example.test']]) {
    assert.equal(await confirmAppleRelay(a, b), false);
  }
  assert.equal(calls.length, 1);
});

test('decline, cancel and close all deny the binding', async t => {
  mockWindows(t, 11);
  assert.equal(await confirmAppleRelay(expected, relay), false);
});

test('native dialog expiry is distinct from declining or approving', async t => {
  const calls = mockWindows(t, 12);
  assert.equal(await confirmAppleRelay(expected, relay), 'timeout');
  assert.match(calls[0].script, /\$answer -eq -1\) \{ exit 12 \}\s+exit 11/);
});

test('never confuse successful script exit with explicit approval', async t => {
  mockWindows(t, 0);
  await assert.rejects(confirmAppleRelay(expected, relay), unavailable);
});

test('watchdogs close stalled helpers and do not approve on timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = mockWindows(t);
  const pending = confirmAppleRelay(expected, relay);
  t.mock.timers.tick(124_999);
  assert.ok(!calls[0].child.killed);
  t.mock.timers.tick(1);
  assert.equal(await pending, 'timeout');
  const opening = openAppleLogin(challenge());
  t.mock.timers.tick(15_000);
  await assert.rejects(opening, unavailable);
  assert.ok(calls.every(call => call.child.killed));
});

test('cancellation stops the helper, unhooks the listener and hides the reason', async t => {
  const calls = mockWindows(t);
  const controller = new AbortController();
  const pending = confirmAppleRelay(expected, relay, controller.signal);
  controller.abort(Error(expected));
  await assert.rejects(pending, unavailable);
  assert.ok(calls[0].child.killed);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(openAppleLogin(challenge(), controller.signal), unavailable);
  assert.equal(calls.length, 1);
});

test('process failures never expose private details', async t => {
  mockWindows(t, child => child.emit('error', Error(challenge())));
  await assert.rejects(openAppleLogin(challenge()), unavailable);
});

test('unsupported platforms cannot launch either helper', async t => {
  const calls = mockWindows(t, 0, 'linux');
  await assert.rejects(openAppleLogin(challenge()), unavailable);
  await assert.rejects(confirmAppleRelay(expected, relay), unavailable);
  assert.equal(calls.length, 0);
});

test('Windows PowerShell can parse both static scripts without executing them', { skip: process.platform !== 'win32' }, async t => {
  const calls = mockWindows(t, 0);
  await openAppleLogin(challenge());
  await assert.rejects(confirmAppleRelay(expected, relay), unavailable);
  const parser = [
    '$source = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))',
    '$tokens = $null; $errors = $null',
    '$null = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)',
    'if ($errors.Count) { exit 1 }',
  ].join('\n');
  for (const { file, args } of calls) {
    const check = childProcess.spawnSync(file, ['-NoProfile', '-NonInteractive', '-Command', parser],
      { input: args.at(-1), windowsHide: true, timeout: 10_000 });
    assert.equal(check.status, 0);
  }
});
