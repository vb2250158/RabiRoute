import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeCallPage, readCallDevices } from '../../src/plugins/io.rabiroute.manager.core/web/components/modelCallHistoryPages';

const call = (id: string, minute: number, status = 'succeeded') => ({
  id, startedAt: new Date(Date.UTC(2026, 11, 9, 9, minute)).toISOString(), status,
});

test('refresh replaces the visible head and preserves already loaded continuation', () => {
  const earlier = { items: [call('running', 4, 'running'), call('head', 3), call('old', 2)], nextCursor: 'old-cursor', checkedAt: 10 };
  const refreshed = mergeCallPage(earlier, {
    items: [call('new', 5), call('running', 4), call('head', 3)], nextCursor: 'recent-cursor',
  }, false, 20);
  assert.deepEqual(refreshed.items.map(item => [item.id, item.status]), [
    ['new', 'succeeded'], ['running', 'succeeded'], ['head', 'succeeded'], ['old', 'succeeded'],
  ]);
  assert.equal(refreshed.nextCursor, 'old-cursor');
  const appended = mergeCallPage(refreshed, { items: [call('old', 2), call('older', 1)], nextCursor: null }, true, 30);
  assert.deepEqual(appended.items.map(item => item.id), ['new', 'running', 'head', 'old', 'older']);
  assert.equal(appended.checkedAt, 20);
  assert.equal(appended.nextCursor, null);
});

test('refresh uses the new cursor when the previous window no longer overlaps', () => {
  const previous = { items: [call('old', 1)], nextCursor: 'old-cursor', checkedAt: 10 };
  assert.deepEqual(mergeCallPage(previous, { items: [call('new', 5)], nextCursor: 'recent-cursor' }, false, 20),
    { items: [call('new', 5)], nextCursor: 'recent-cursor', checkedAt: 20 });
  assert.deepEqual(mergeCallPage(previous, { items: [], nextCursor: null }, false, 20),
    { items: [], nextCursor: null, checkedAt: 20 });
});

test('device reads start progressively with bounded concurrency and stop admitting after cancellation', async () => {
  const controller = new AbortController();
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const pending = readCallDevices(['local', 'first', 'slow', 'fourth', 'fifth', 'later'], controller.signal, async id => {
    started.push(id);
    await new Promise<void>(resolve => release.set(id, resolve));
  });
  assert.deepEqual(started, ['local', 'first', 'slow']);
  release.get('local')!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['local', 'first', 'slow', 'fourth']);
  controller.abort();
  for (const resume of release.values()) resume();
  await pending;
  assert.deepEqual(started, ['local', 'first', 'slow', 'fourth']);
});
