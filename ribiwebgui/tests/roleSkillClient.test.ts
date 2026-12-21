import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoleSkillBrowser, roleSkillPath, type RoleSkillState } from '../src/roleSkillClient.ts';
const state = (): RoleSkillState => ({ roleId: '', items: [], detail: null, loading: false, detailLoading: false, error: false, detailError: false });
const skill = (id = 'one') => ({ id, title: '<script>unsafe</script>', summary: 'summary', keywords: [], status: 'active', updatedAt: '', content: '<b>plain text</b>' });
const response = (data: unknown) => Response.json({ code: 0, data });
test('paths encode both resource parameters', () => {
  assert.equal(roleSkillPath('a/b', 'c ?'), '/api/roles/a%2Fb/skills/c%20%3F');
  assert.throws(() => roleSkillPath(''));
});
test('loading, empty, failure, detail identity and plain text data', async () => {
  const s = state(); let reply = response([]);
  const browser = createRoleSkillBrowser(s, (async () => reply) as typeof fetch);
  const pending = browser.load('role'); assert.equal(s.loading, true); await pending;
  assert.equal(s.loading, false); assert.deepEqual(s.items, []); assert.equal(s.error, false);
  reply = new Response('', { status: 403 }); await browser.load('role'); assert.equal(s.error, true);
  reply = response([skill()]); await browser.load('role'); assert.equal(s.items[0].title, '<script>unsafe</script>');
  reply = response(skill()); await browser.select('one'); assert.equal(s.detail?.content, '<b>plain text</b>');
  reply = response(skill('wrong')); await browser.select('one'); assert.equal(s.detailError, true); assert.equal(s.detail, null);
});
test('role changes discard stale list and detail even when transport ignores abort', async () => {
  const s = state(); const calls: Array<{ resolve: (value: Response) => void; signal: AbortSignal }> = [];
  const browser = createRoleSkillBrowser(s, ((_url, init) => new Promise(resolve => calls.push({ resolve, signal: init?.signal as AbortSignal }))) as typeof fetch);
  const first = browser.load('old'); const second = browser.load('new');
  assert.equal(calls[0].signal.aborted, true);
  calls[1].resolve(response([skill('new')])); await second;
  calls[0].resolve(response([skill('old')])); await first;
  assert.equal(s.items[0].id, 'new');
  const detail = browser.select('new'); const third = browser.load('third');
  calls[3].resolve(response([])); await third;
  calls[2].resolve(response(skill('new'))); await detail;
  assert.equal(s.detail, null); assert.equal(s.detailLoading, false); assert.equal(s.roleId, 'third');
});
test('dispose aborts outstanding work and prevents stale error state', async () => {
  const s = state(); let reject!: (e: Error) => void;
  const browser = createRoleSkillBrowser(s, (() => new Promise((_resolve, fail) => { reject = fail; })) as typeof fetch);
  const pending = browser.load('role'); browser.dispose(); reject(new Error('old error')); await pending;
  assert.equal(s.error, false);
});
test('same-role refresh preserves valid cards during a transient failure and isolates malformed rows', async () => {
  const s = state();
  let reply = response([skill('one'), skill('two')]);
  const browser = createRoleSkillBrowser(s, async () => reply);
  await browser.load('example');
  const original = s.items;
  reply = new Response(null, { status: 503 });
  const refresh = browser.load('example');
  assert.equal(s.items, original);
  await refresh;
  assert.equal(s.items, original);
  assert.equal(s.error, true);
  assert.equal(s.listErrorStatus, 503);
  reply = response([skill('three'), null, skill('four')]);
  await browser.load('example');
  assert.equal(s.listErrorStatus, undefined);
  assert.deepEqual(s.items.map(item => item.id), ['three', 'four']);
  assert.equal(s.error, true);
  reply = response([]);
  await browser.load('example');
  assert.deepEqual(s.items, []);
  assert.equal(s.error, false);
});

test('role changes and access denial clear a previous skill list', async () => {
  const s = state();
  let reply = response([]);
  const browser = createRoleSkillBrowser(s, async () => reply);
  for (const status of [401, 403, 404, 503]) {
    reply = response([skill()]);
    await browser.load('example');
    assert.equal(s.items.length, 1);
    assert.equal(s.listErrorStatus, undefined);
    reply = new Response(null, { status });
    await browser.load(status === 503 ? 'other' : 'example');
    assert.equal(s.items.length, 0);
    assert.equal(s.listErrorStatus, status);
    assert.equal(s.error, true);
  }
});

test('a late detail opened from an old card cannot survive access revocation', async () => {
  const s = state();
  const pending: Array<(reply: Response) => void> = [];
  const browser = createRoleSkillBrowser(s, async () => new Promise<Response>(resolve => { pending.push(resolve); }));
  const initial = browser.load('example');
  pending.shift()!(response([skill()]));
  await initial;
  const refreshed = browser.load('example');
  const detail = browser.select('one');
  pending.shift()!(new Response(null, { status: 403 }));
  await refreshed;
  pending.shift()!(response(skill()));
  await detail;
  assert.equal(s.items.length, 0);
  assert.equal(s.detail, null);
  assert.equal(s.detailLoading, false);
});
