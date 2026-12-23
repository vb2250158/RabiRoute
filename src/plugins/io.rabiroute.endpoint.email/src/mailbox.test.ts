import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { disposeEmailClients, runImapPoll, type EmailEndpoint, type EmailSocketFactory } from './email.js';
import { browseMailbox, searchImapFolders, type MailQuery } from './mailbox.js';

const endpoint: EmailEndpoint = {
  username: 'tester@example.invalid', password: crypto.randomUUID().replaceAll('-', '').slice(0, 16), from: 'tester@example.invalid',
  smtpHost: 'smtp.example.invalid', smtpPort: 465, smtpSecure: true, imapHost: 'imap.qq.com', imapPort: 993
};

const literal = (text: string) => '{' + Buffer.byteLength(text) + '}\r\n' + text;
const selected = (count: number) => '* ' + count + ' EXISTS\r\n* OK [UIDVALIDITY 42] generation\r\n';
const headers = 'Subject: =?utf-8?B?5rWL6K+V?=\r\nFrom: 小明 <a@example.invalid>\r\n'
  + 'To: =?UTF-8?Q?A_B?= <b@example.invalid>\r\nDate: Mon, 1 Jan 2024 00:00:00 +0000\r\n\r\n';
const row = (seq: number, uid: number, raw = headers) => '* ' + seq + ' FETCH (BODY[HEADER.FIELDS (SUBJECT FROM TO DATE)]<0> '
  + literal(raw) + ' FLAGS (' + (seq % 2 ? '\\Seen' : '') + ') UID ' + uid + ')\r\n';

// No network fallback. Deliver a greeting only when the client actually opens its socket.
function server(respond: (command: string) => string | undefined) {
  const commands: string[] = [];
  const socket = new EventEmitter();
  let destroyed = false;
  let authTag = '';
  const send = (data: string) => {
    const bytes = Buffer.from(data);
    const at = bytes.indexOf('小') + 1;
    if (at) socket.emit('data', bytes.subarray(0, at));
    socket.emit('data', bytes.subarray(at));
  };
  const socketFactory: EmailSocketFactory = target => {
    assert.equal(target.secure, true);
    assert.equal(target.port, 993);
    queueMicrotask(() => send('* OK ready\r\n'));
    return Object.assign(socket, {
      write(chunk: string) {
        const line = chunk.slice(0, -2);
        if (authTag) {
          commands.push(line);
          send((commands.at(-2)?.startsWith('UID SEARCH ') ? respond(line) ?? '' : '') + authTag + ' OK accepted\r\n');
          authTag = '';
          return;
        }
        const tag = line.slice(0, line.indexOf(' '));
        const command = line.slice(tag.length + 1);
        commands.push(command);
        if (/^UID SEARCH CHARSET UTF-8 TEXT \{\d+\}$/.test(command)) {
          authTag = tag;
          send('+ continue\r\n');
          return;
        }
        if (command === 'AUTHENTICATE XOAUTH2') {
          authTag = tag;
          send('+ \r\n');
          return;
        }
        const data = /^(LOGIN |LOGOUT|ID )/.test(command) ? '' : respond(command);
        if (data !== undefined) send(data + tag + ' OK done\r\n');
      },
      destroy() {
        destroyed = true;
        socket.emit('close');
      }
    });
  };
  return { socketFactory, commands, timeoutMs: 1000, get closed() { return destroyed; } };
}

test('NetEase ID before LIST, selectable folders with modified UTF-7, quoted escapes and literals', async () => {
  const wireName = '&' + Buffer.from('已发送', 'utf16le').swap16().toString('base64') + '-';
  const fixture = server(() => '* LIST (\\Noselect) "/" "[Gmail]"\r\n* LIST () NIL INBOX\r\n'
    + '* LIST (\\Sent) "/" ' + literal(wireName) + '\r\n* LIST () "/" "A &- B \\"x\\""\r\n');
  assert.deepEqual(await browseMailbox({ ...endpoint, imapHost: 'imap.163.com' }, { action: 'folders' }, fixture), {
    folders: [{ id: 'INBOX', name: 'INBOX' }, { id: wireName, name: '已发送' }, { id: 'A &- B "x"', name: 'A & B "x"' }]
  });
  assert.deepEqual(fixture.commands.slice(1), ['ID ("name" "RabiRoute" "version" "1")', 'LIST "" "*"', 'LOGOUT']);
  assert.equal(fixture.closed, true);
});

test('QQ page contains only requested headers, ordered by UID, with Unicode and literal data isolated', async () => {
  const fixture = server(command => command.startsWith('EXAMINE') ? selected(1000000) :
    row(999999, 3100100) + '* 3 FETCH (UID 19 FLAGS (\\Seen))\r\n'
    + row(1000000, 8100000, 'Subject: 中文\r\na3 NO unrelated\r\n* 1 FETCH (UID 1)\r\n\r\n'));
  const result = await browseMailbox(endpoint, { action: 'list', folder: 'Project "X"', limit: 2 }, fixture);
  assert.deepEqual(result, {
    folder: 'Project "X"', uidValidity: 42, total: 1000000, nextBeforeUid: 3100100,
    items: [
      { uid: 8100000, subject: '中文', from: '', to: '', unread: true },
      { uid: 3100100, subject: '测试', from: '小明 <a@example.invalid>', to: 'A B <b@example.invalid>', unread: false, date: 1704067200 }
    ]
  });
  assert.deepEqual(fixture.commands.slice(1), ['EXAMINE "Project \\"X\\""',
    'FETCH 999999:1000000 (UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO DATE)]<0.16384>)', 'LOGOUT']);
});

test('older pages use a stable UID despite arrival and deletion including a missing cursor', async () => {
  for (const deleted of [false, true]) {
    const fixture = server(command => {
      if (command.startsWith('EXAMINE')) return selected(5);
      if (command === 'UID FETCH 8000000 (UID)') return deleted ? '' : '* 3 FETCH (UID 8000000)\r\n';
      const probe = /^FETCH (\d+) \(UID\)$/.exec(command);
      if (probe) return '* ' + probe[1] + ' FETCH (UID ' + [0, 11, 38, 9000001, 9000002, 9000003][Number(probe[1])] + ')\r\n';
      if (command.startsWith('FETCH 1:2 ')) return row(1, 11) + row(2, 38);
      return '';
    });
    const result = await browseMailbox(endpoint, { action: 'list', beforeUid: 8000000, uidValidity: 42, limit: 2 }, fixture);
    assert.ok('items' in result);
    assert.deepEqual(result.items.map(item => item.uid), [38, 11]);
    assert.equal(result.nextBeforeUid, undefined);
    assert.equal(fixture.commands.filter(command => command.includes('BODY.PEEK')).length, 1);
    assert.equal(fixture.commands.some(command => command.includes('SEARCH')), false);
  }
});

test('empty folder and UIDVALIDITY replacement never request message data', async () => {
  const fixture = server(() => selected(0));
  assert.deepEqual(await browseMailbox(endpoint, { action: 'list' }, fixture),
    { folder: 'INBOX', uidValidity: 42, total: 0, items: [] });
  for (const action of ['list', 'read'] as const) {
    const changed = server(() => selected(4));
    await assert.rejects(browseMailbox(endpoint, { action, uidValidity: 40, ...(action === 'read' ? { uid: 1 } : { beforeUid: 2 }) }, changed),
      /MAILBOX_CHANGED/);
    assert.equal(changed.closed, true);
    assert.equal(changed.commands.some(command => command.includes('FETCH')), false);
  }
});

const read = { action: 'read', uid: 7, uidValidity: 42 } as const;

test('Outlook and Gmail read one MIME message via XOAUTH2 and PEEK without quoting a secret in errors', async () => {
  const raw = headers.trimEnd() + '\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n'
    + Buffer.from('<p>你好</p><script>hidden()</script>').toString('base64');
  for (const imapHost of ['imap.gmail.com', 'outlook.office365.com']) {
    const fixture = server(command => command.startsWith('EXAMINE') ? selected(1) :
      '* 1 FETCH (FLAGS (\\Seen) RFC822.SIZE ' + Buffer.byteLength(raw) + ' BODY[]<0> ' + literal(raw) + ' UID 7)\r\n');
    const oauth = { ...endpoint, imapHost, oauthRef: 'ref', authorize: async () => 'fake-token' };
    const result = await browseMailbox(oauth, read, fixture);
    assert.ok('message' in result);
    assert.equal(result.message.text, '你好');
    assert.equal(result.message.truncated, undefined);
    assert.equal(result.message.unread, false);
    assert.deepEqual(fixture.commands, ['AUTHENTICATE XOAUTH2', 'fake-token', 'EXAMINE "INBOX"',
      'UID FETCH 7 (UID FLAGS RFC822.SIZE BODY.PEEK[]<0.524288>)', 'LOGOUT']);
  }
});

test('read is bounded, reports partial content and does not substitute a different UID', async () => {
  const fixture = server(command => command.startsWith('EXAMINE') ? selected(1) :
    '* 1 FETCH (UID 7 FLAGS () RFC822.SIZE 9000000 BODY[]<0> ' + literal(headers + '前段') + ')\r\n');
  const result = await browseMailbox(endpoint, read, fixture);
  assert.ok('message' in result);
  assert.equal(result.message.text, '前段');
  assert.equal(result.message.truncated, true);
  const missing = server(command => command.startsWith('EXAMINE') ? selected(1) : row(1, 123));
  await assert.rejects(browseMailbox(endpoint, read, missing), /MAIL_NOT_FOUND/);
  const overflow = server(command => command.startsWith('EXAMINE') ? selected(1) :
    '* 1 FETCH (UID 7 BODY[]<0> {999999999}\r\n');
  await assert.rejects(browseMailbox(endpoint, read, overflow), /MAIL_READ_FAILED/);
  assert.equal(overflow.closed, true);
});

test('malformed or incomplete requests never log in', async () => {
  const fixture = server(() => '');
  const bad: MailQuery[] = [
    { action: 'search', q: 'safe\r\nA3 NOOP' }, { action: 'search', q: ' ' }, { action: 'search' },
    { action: 'search', q: 'a'.repeat(257) }, { action: 'list', q: 'word' }, { action: 'search', q: 'ok', beforeUid: 3 },
    { action: 'list', folder: 'A\r\na2 STORE 1' }, { action: 'list', folder: '\0' }, { action: 'list', folder: '中文' },
    { action: 'list', limit: 0 }, { action: 'list', limit: 51 }, { action: 'list', beforeUid: 3 },
    { action: 'read', uid: 7 }, { ...read, uid: 0 }, { ...read, uid: 1.2 }, { ...read, uidValidity: 2 ** 32 }
  ];
  for (const query of bad) await assert.rejects(browseMailbox(endpoint, query, fixture), /MAIL_INVALID_QUERY/);
  assert.deepEqual(fixture.commands, []);
});

test('中文检索按 UTF-8 字节数发送字面量，收到服务端许可后再发搜索词', async () => {
  const fixture = server(cmd => cmd.startsWith('EXAMINE') ? selected(20) : cmd === '邮件' ? '* SEARCH\r\n' : '');
  const page = await browseMailbox(endpoint, { action: 'search', q: '邮件' }, fixture);
  assert.deepEqual(page, { folder: 'INBOX', uidValidity: 42, total: 0, items: [] });
  assert.deepEqual(fixture.commands.slice(2), ['UID SEARCH CHARSET UTF-8 TEXT {6}', '邮件', 'LOGOUT']);
});

test('只读历史检索跨过最新 50 封，按 UID 去重翻页，保留同名邮件', async () => {
  function searchServer() {
    return server(command => {
      if (command.startsWith('EXAMINE')) return selected(1200);
      if (command.startsWith('UID SEARCH TEXT ')) return '* SEARCH 10 12 10 997\r\n';
      if (command.startsWith('UID FETCH 997,12 ')) return row(6, 12) + row(998, 997) + row(1, 2);
      if (command.startsWith('UID FETCH 10 ')) return row(5, 10);
      return '';
    });
  }
  const fixture = searchServer();
  const query = { action: 'search', q: 'a "b"\\c', limit: 2 } as const;
  const page = await browseMailbox(endpoint, query, fixture);
  assert.ok('items' in page);
  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map(row => row.uid), [997, 12]);
  assert.equal(page.nextBeforeUid, 12);
  assert.equal(fixture.commands[2], String.raw`UID SEARCH TEXT "a \"b\"\\c"`);
  const second = await browseMailbox(endpoint, { ...query, beforeUid: page.nextBeforeUid, uidValidity: page.uidValidity }, searchServer());
  assert.ok('items' in second);
  assert.deepEqual(second.items.map(row => row.uid), [10]);
  assert.equal(second.nextBeforeUid, undefined);
  assert.equal(fixture.commands.some(s => /SELECT|STORE|BODY\[/.test(s)), false);
});

test('跨文件夹检索用同一次登录，交集和并集保留文件夹内的 UID，空文件夹无需请求内容', async () => {
  for (const match of ['all', 'any'] as const) {
    const fixture = server(command => {
      if (command.startsWith('LIST')) return '* LIST () "/" INBOX\r\n* LIST (\\Sent) "/" "Sent"\r\n* LIST () "/" Empty\r\n';
      if (command.startsWith('EXAMINE')) return selected(command.includes('Empty') ? 0 : 9700);
      if (command.startsWith('UID SEARCH ')) return command.includes('project') ? '* SEARCH 20 40\r\n' : '* SEARCH 5 40\r\n';
      if (command.startsWith('UID FETCH ')) return row(5, 5) + row(20, 20) + row(40, 40);
      return '';
    });
    const result = await searchImapFolders(endpoint, ['demo', 'project'], match, fixture);
    assert.equal(result.complete, true);
    assert.deepEqual(result.pages.map(page => page.folder), ['INBOX', 'Sent']);
    for (const page of result.pages) assert.deepEqual(page.items.map(hit => hit.uid), match === 'all' ? [40] : [40, 20, 5]);
    assert.equal(fixture.commands.filter(command => command.startsWith('LOGIN')).length, 1);
    assert.equal(fixture.commands.filter(command => command.startsWith('UID SEARCH')).length, 4);
  }
});

test('搜索、分页和文件夹发现缺失时不会伪造完整结果', async () => {
  const missing = server(cmd => cmd.startsWith('EXAMINE') ? selected(1200) : row(1200, 2300));
  await assert.rejects(browseMailbox(endpoint, { action: 'list', limit: 50 }, missing), /MAILBOX_CHANGED/);
  const noSearch = server(cmd => cmd.startsWith('EXAMINE') ? selected(1200) : '');
  await assert.rejects(browseMailbox(endpoint, { action: 'search', q: 'term' }, noSearch), /MAIL_READ_FAILED/);
  const gap = server(cmd => cmd.startsWith('LIST') ? '* LIST () "/" INBOX\r\n* LIST () "/" Sent\r\n'
    : cmd.includes('Sent') ? '' : cmd.startsWith('EXAMINE') ? selected(1) : cmd.includes('SEARCH') ? '* SEARCH 3\r\n' : row(1, 3));
  const partial = await searchImapFolders(endpoint, ['term'], 'all', gap);
  assert.equal(partial.complete, false);
  assert.equal(partial.pages.length, 1);
  assert.equal(partial.pages[0]?.items[0]?.uid, 3);
});

test('timeout, cancellation, endpoint disposal and transport errors release sockets without leaking details', async () => {
  const hanging = server(() => undefined);
  await assert.rejects(browseMailbox(endpoint, { action: 'list' }, { ...hanging, timeoutMs: 30 }), /MAIL_TIMEOUT/);
  assert.equal(hanging.closed, true);
  const controller = new AbortController();
  const stopping = server(() => { controller.abort(new Error('private')); return undefined; });
  await assert.rejects(browseMailbox(endpoint, { action: 'list' }, { ...stopping, signal: controller.signal }), /MAIL_ABORTED/);
  assert.equal(stopping.closed, true);
  const disposed = server(() => { disposeEmailClients(); return undefined; });
  await assert.rejects(browseMailbox(endpoint, { action: 'list' }, disposed), /MAIL_READ_FAILED/);
  assert.equal(disposed.closed, true);
  const failed = server(() => { throw new Error('private ' + endpoint.password); });
  await assert.rejects(browseMailbox(endpoint, { action: 'list' }, failed), { message: 'MAIL_READ_FAILED' });
  assert.equal(failed.closed, true);
});

test('listener startup establishes a baseline without replay, then collects all arrivals in a previously empty inbox', async () => {
  const next = server(() => selected(15000) + '* OK [UIDNEXT 40000] next\r\n');
  assert.deepEqual(await runImapPoll({ endpoint, initialized: false, ...next }), { messages: [], lastUid: 39999 });
  assert.deepEqual(next.commands.slice(1), ['SELECT INBOX', 'LOGOUT']);
  const existing = server(command => command.startsWith('SELECT') ? selected(100000) : '* SEARCH 990000\r\n');
  assert.deepEqual(await runImapPoll({ endpoint, initialized: false, ...existing }), { messages: [], lastUid: 990000 });
  assert.deepEqual(existing.commands.slice(1), ['SELECT INBOX', 'UID SEARCH UID *', 'LOGOUT']);
  const empty = server(() => selected(0));
  assert.deepEqual(await runImapPoll({ endpoint, initialized: false, ...empty }), { messages: [], lastUid: 0 });
  const arriving = server(command => {
    if (command.startsWith('SELECT')) return selected(2);
    if (command.startsWith('UID SEARCH')) return '* SEARCH 10 11\r\n';
    return '* 1 FETCH (UID ' + command.split(' ')[2] + ' RFC822.HEADER ' + literal('Subject: test\r\n\r\n') + ')\r\n';
  });
  const result = await runImapPoll({ endpoint, initialized: true, lastUid: 0, ...arriving });
  assert.deepEqual(result.messages.map(item => item.uid), [10, 11]);
  assert.equal(result.lastUid, 11);
});
