import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createQqWebmail } from '../qqWebmail.mjs';
import { createQqReader, webDate } from '../qqReader.mjs';
import { validQqAccount, qqProfile } from '../qqWindow.mjs';

const account = '12345678@qq.com';

test('QQ web expires only pending logins without probing in the background', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  let state = 'waiting', probes = 0, releases = 0;
  const web = createQqWebmail({ access: () => true }, lifetime.signal, process.cwd(), () => ({ clear() {} }),
    async (_, expected, signal) => {
      signal.addEventListener('abort', () => { releases++; });
      return { probe: async () => { probes++; return { state }; } };
    });
  const run = action => web.operation.handler({ body: { action, account } });
  assert.equal((await run('start')).body.data.state, 'waiting');
  t.mock.timers.tick(599999);
  assert.equal(probes, 1);
  assert.equal(releases, 0);
  t.mock.timers.tick(1);
  assert.equal(releases, 1);
  assert.equal((await run('status')).body.data.state, 'closed');
  state = 'ready';
  assert.equal((await run('start')).body.data.state, 'ready');
  t.mock.timers.tick(600001);
  assert.equal(probes, 2);
  assert.equal(web.active().length, 1);
  state = 'waiting';
  assert.equal(await web.active()[0].validate(), false);
  t.mock.timers.tick(600000);
  assert.equal(releases, 2);
  await run('start');
  lifetime.abort();
  t.mock.timers.tick(600000);
  assert.equal(releases, 3);
});

test('QQ Web only opens a provider window for an authorized numeric mailbox. Verification, replacement and close invalidate access', async t => {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  let permitted = false, starts = 0, releases = 0, resets = 0, state = 'waiting';
  const manager = { access: () => permitted, readOnly: false };
  const web = createQqWebmail(manager, lifetime.signal, process.cwd(), () => ({ clear() { resets++; } }),
    async (_, expected, signal) => {
      assert.equal(expected, account);
      signal.addEventListener('abort', () => { releases++; });
      starts++;
      return { probe: async () => ({ state }) };
    });
  const operation = (action, address = account) => web.operation.handler({ body: { action, account: address } });
  assert.equal((await operation('start')).status, 403);
  permitted = true;
  manager.readOnly = true;
  assert.equal((await operation('start')).status, 403);
  manager.readOnly = false;
  for (const address of ['a@qq.com', '123456@other.invalid', '../web', '12345678@qq.com\n']) {
    assert.equal(validQqAccount(address), false);
    assert.equal((await operation('start', address)).status, 400);
    assert.throws(() => qqProfile(process.cwd(), address));
  }
  const root = process.cwd();
  const profile = qqProfile(root, account);
  assert.equal(path.dirname(profile), path.join(root, 'mail', 'qq-web'));
  assert.ok(!profile.includes(account));
  assert.equal((await operation('start')).body.data.state, 'waiting');
  assert.equal(web.active().length, 0);
  state = 'other-account';
  assert.equal((await operation('status')).body.data.state, 'other-account');
  assert.equal(web.active().length, 0);
  state = 'ready';
  const first = await operation('start');
  assert.equal(starts, 1);
  const [connected] = web.active();
  assert.equal(connected.owner.account, account);
  assert.equal(connected.owner.readOnly, true);
  assert.equal(connected.owner.source, 'qq-web');
  state = 'other-account';
  assert.equal(await connected.validate(), false);
  assert.equal(resets, 1);
  assert.equal(web.active().length, 0);
  state = 'ready';
  assert.notEqual((await operation('status')).body.data.routeId, first.body.data.routeId);
  assert.equal((await operation('close')).body.data.state, 'closed');
  assert.equal(releases, 1);
  assert.equal(await connected.validate(), false);
  assert.equal(web.active().length, 0);
  await operation('start');
  lifetime.abort();
  assert.equal(releases, 2);
  assert.equal((await operation('start')).status, 403);
});

test('QQ web date labels use the previous year at New Year and local calendar days', () => {
  const now = new Date(2026, 0, 1, 17, 20);
  assert.equal(webDate('12/31', now), new Date(2025, 11, 31).getTime() / 1000);
  assert.equal(webDate('昨天 23:59', now), new Date(2025, 11, 31, 23, 59).getTime() / 1000);
  assert.equal(webDate('2022/11/02', now), new Date(2022, 10, 2).getTime() / 1000);
  assert.equal(webDate('unknown', now), undefined);
});

function fakeWindow() {
  const rows = Array.from({ length: 135 }, (_, i) => ({
    key: 'opaque-' + i, position: i, from: 'Sender', subject: 'Same subject',
    dateLabel: '11/17', folderName: '收件箱', unread: i === 0, digest: 'Preview'
  }));
  const sent = { ...rows[22], key: 'sent-only', folderName: '已发送' };
  let offset = 0, state = 'ready';
  return {
    set state(value) { state = value; },
    async probe() { return { state }; },
    async run(_script, { action, term, advance, offset: jump }) {
      if (state !== 'ready') return { state };
      if (action === 'folders') return { state, folders: ['收件箱', '已发送'] };
      if (action === 'scroll') {
        offset = advance ? offset + 19 : jump;
        return { state, moved: true };
      }
      if (action === 'rows') {
        if (term) return { state, total: 2, rows: [rows[0], sent], atEnd: true, top: 0 };
        return { state, total: offset ? -1 : rows.length, rows: rows.slice(offset, offset + 30),
          top: offset, atEnd: offset + 30 >= rows.length };
      }
      return { state };
    }
  };
}
test('QQ virtual scrolling keeps overlap, true folder total, stable cursors, and only returns previews', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const win = fakeWindow();
  const reader = createQqReader(win, account, controller.signal);
  const read = query => reader.read(query, controller.signal);
  const page = await read({ action: 'list', limit: 50 });
  const next = await read({ action: 'list', limit: 50, uidValidity: page.uidValidity, beforeUid: page.nextBeforeUid });
  assert.equal(new Set([...page.items, ...next.items].map(x => x.uid)).size, 100);
  assert.equal(next.total, 135);
  const response = await reader.search(['project'], 'all', controller.signal);
  assert.equal(response.complete, true);
  assert.deepEqual(response.pages.map(x => x.folder), ['INBOX', 'Sent']);
  assert.equal(response.pages[0].items[0].uid, page.items[0].uid);
  const detail = { action: 'read', folder: 'INBOX', uid: page.items[0].uid, uidValidity: page.uidValidity };
  const preview = (await read(detail)).message;
  assert.equal(preview.unread, true);
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.text, 'Preview');
  assert.ok(!JSON.stringify(response).includes('opaque-'));
  win.state = 'other-account';
  await assert.rejects(read(detail), /MAIL_WEB_ACCOUNT/);
  win.state = 'ready';
  await assert.rejects(read(detail), /MAILBOX_CHANGED/);
  controller.abort();
  await assert.rejects(read({ action: 'list' }));
});

test('QQ Web waits only during login, observes closure and ignores a replaced window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const lifetime = new AbortController(), windows = [];
  t.after(() => lifetime.abort());
  let probes = 0, resets = 0, state = 'waiting';
  const web = createQqWebmail({ access: () => true }, lifetime.signal, process.cwd(),
    () => ({ clear() { resets++; } }), async (_, address, signal) => {
      const win = { signal, probe: async () => { probes++; return { state }; },
        onClosed(fn) { this.exited = fn; } };
      windows.push(win);
      return win;
    });
  const call = action => web.operation.handler({ body: { action, account } });
  await call('start');
  t.mock.timers.tick(600000);
  assert.equal(probes, 1);
  assert.ok(windows[0].signal.aborted);
  state = 'ready';
  await call('start');
  windows[0].exited();
  t.mock.timers.tick(700000);
  assert.equal(probes, 2);
  assert.equal(web.active().length, 1);
  assert.equal(resets, 1);
  windows[1].exited();
  assert.equal(web.active().length, 0);
  assert.equal(resets, 2);
  await call('start');
  state = 'other-account';
  await call('status');
  t.mock.timers.tick(600000);
  assert.ok(windows[2].signal.aborted);
});
