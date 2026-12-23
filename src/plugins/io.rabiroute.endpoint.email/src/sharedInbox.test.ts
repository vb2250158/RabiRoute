import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { EmailAuthError, EmailProtocolError } from './email.js';
import { parseSharedInbox, readSharedInbox } from './sharedInbox.js';

const account = 'inbox+tag@example.com';
const token = 'aB19'.repeat(16);
const access = { account, token };
const base = 'https://icloud.mida.vip';
const link = base + '/messages/' + encodeURIComponent(account) + '?token=' + token;
const createdAt = '2026-09-12T11:12:13.123Z';
const receivedAt = '2026-09-12T11:10:20+01:00';
const reply = (emails: unknown[] = [], overrides = {}) =>
  Response.json({ ok: true, data: { aliasEmail: account, shareStatus: 'active', emails, ...overrides } });

test('分享链接仅接受固定站点、单个邮箱地址和唯一的 64 位十六进制 token', () => {
  assert.deepEqual(parseSharedInbox(' ' + link + '\n'), access);
  assert.deepEqual(parseSharedInbox(link.replace(encodeURIComponent(account), account)), access);
  for (const invalid of [
    link.replace('https:', 'http:'), link.replace(base, base + '.example.org'), link.replace(base, base + ':444'),
    link.replace('https://', 'https://name:pass@'), link.replace('https://', 'https://@'),
    link.replace('/messages/', '/other/../messages/'), link.replace('/messages/', '/messages/../messages/'),
    link + '#', link + '#extra', link + '&token=' + token, link + '&other=value', link + 'a',
    link.slice(0, -1), link.slice(0, -1) + 'g', link.replace('?token=', '?key=')
  ]) assert.equal(parseSharedInbox(invalid), undefined);
  for (const alias of ['bad', 'no@domain', '.a@b.com', 'u@-example.com', 'a..b@example.com', 'u%00@example.com',
    'u%2Fv@example.com', 'u%5C@example.com', 'u%0D%0A@example.com', '%c0%af@example.com', 'u%2540example.com']) {
    assert.equal(parseSharedInbox(link.replace(encodeURIComponent(account), alias)), undefined);
  }
});

test('固定只读接口默认读取全部，按 id 倒序，只投影纯文本并保留有效邮件', async () => {
  let url: URL | undefined;
  let init: RequestInit | undefined;
  const result = await readSharedInbox(access, {
    fetch: async (input, options) => {
      url = new URL(String(input));
      init = options;
      return reply([
        { id: 2, createdAt, htmlContent: '<p>Hello &amp; welcome</p><script>hidden()</script>', messageId: 'private' },
        null, { id: '5' }, { id: 0 }, { id: 4, deletedAt: createdAt },
        { id: 7, createdAt, receivedAt, fromName: 'Example', fromAddress: 'sender@example.org', toAddress: account,
          subject: 'Subject', textContent: 'Hello', htmlContent: '<b>unused</b>', verificationCode: 'private', token }
      ], { aliasEmail: account.toUpperCase(), token });
    }
  });
  assert.ok(url);
  assert.equal(url.origin + url.pathname, base + '/api/messages');
  assert.deepEqual([...url.searchParams], [['alias_email', account], ['token', token], ['range', 'all']]);
  assert.equal(init?.method, 'GET');
  assert.equal(init?.credentials, 'omit');
  assert.equal(init?.redirect, 'error');
  assert.equal(init?.cache, 'no-store');
  assert.ok(init?.signal);
  assert.deepEqual(result, { account, expired: false, emails: [
    { uid: 7, from: 'Example <sender@example.org>', to: account, subject: 'Subject', text: 'Hello',
      date: Math.floor(Date.parse(receivedAt) / 1000), createdAt },
    { uid: 2, from: '', to: '', subject: '', text: 'Hello & welcome',
      date: Math.floor(Date.parse(createdAt) / 1000), createdAt }
  ] });
});

test('保留过期标记，按需传递 latest 和 ISO 开始时间，标记过长正文', async () => {
  let query: URLSearchParams | undefined;
  const result = await readSharedInbox(access, {
    range: 'latest', startTime: receivedAt,
    fetch: async input => {
      query = new URL(String(input)).searchParams;
      return reply([{ id: 1, subject: token, textContent: token + '文'.repeat(70_000) }], { shareStatus: 'expired' });
    }
  });
  assert.equal(query?.get('range'), 'latest');
  assert.equal(query?.get('start_time'), receivedAt);
  assert.equal(result.expired, true);
  assert.equal(result.emails[0].truncated, true);
  assert.ok(result.emails[0].text.length <= 64 * 1024);
  assert.ok(!JSON.stringify(result).includes(token));
});

test('无效的已保存授权与时间参数不会触发网络请求', async () => {
  let attempts = 0;
  const fetch = async () => { attempts++; return reply(); };
  await assert.rejects(readSharedInbox({ account, token: 'invalid' }, { fetch }), EmailAuthError);
  await assert.rejects(readSharedInbox({ account: account + '/path', token }, { fetch }), EmailAuthError);
  await assert.rejects(readSharedInbox(access, { startTime: 'bad', fetch }), EmailProtocolError);
  assert.equal(attempts, 0);
});

test('拒绝错误账号和异常响应，授权、网络和解析错误不暴露链接或响应正文', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(readSharedInbox(access, { fetch: async () => new Response(link, { status }) }),
      (error: Error) => error instanceof EmailAuthError && error.code === status && !String(error).includes(token));
  }
  for (const fetch of [
    async () => { throw new Error(link); },
    async () => new Response(link, { status: 302, headers: { Location: link } }),
    async () => new Response(link, { status: 500 }),
    async () => new Response(link),
    async () => Response.json({ ok: false, message: link }),
    async () => reply([], { aliasEmail: 'other@example.com' }),
    async () => reply([], { shareStatus: 'unexpected' }),
    async () => reply([], { emails: null })
  ]) {
    await assert.rejects(readSharedInbox(access, { fetch }),
      (error: Error) => error instanceof EmailProtocolError && !String(error).includes(token));
  }
});

test('按声明长度和实际收到的字节限制响应，超限时取消剩余读取', async () => {
  await assert.rejects(readSharedInbox(access, {
    fetch: async () => new Response('{}', { headers: { 'Content-Length': String(17 * 1024 * 1024) } })
  }), /响应过大/);
  let cancelled = false;
  const block = new Uint8Array(1024 * 1024);
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(block); },
    cancel() { cancelled = true; }
  });
  await assert.rejects(readSharedInbox(access, { fetch: async () => new Response(stream) }), /响应过大/);
  assert.equal(cancelled, true);
});

test('主动取消会结束未完成的响应读取，异常不回显取消原因', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  const stream = new ReadableStream({ pull() { controller.abort(new Error(link)); } });
  await assert.rejects(readSharedInbox(access, { signal, fetch: async () => new Response(stream) }),
    (error: Error) => error.name === 'AbortError' && !String(error).includes(token));
});

test('超时会中止在途请求且错误中不包含请求地址', async t => {
  const controller = new AbortController();
  let timeout = 0;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeout = ms;
    return controller.signal;
  });
  const request = readSharedInbox(access, {
    signal: new AbortController().signal,
    fetch: (input, options) => new Promise<Response>((_, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error(String(input))), { once: true });
    })
  });
  controller.abort();
  await assert.rejects(request, (error: Error) =>
    error instanceof EmailProtocolError && error.message.includes('超时') && !String(error).includes(token));
  assert.ok(timeout > 0 && timeout <= 30_000);
});
