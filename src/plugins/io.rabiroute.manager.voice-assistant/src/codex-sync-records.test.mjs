import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { accountNote } from './codex-account-note.mjs';
import { confirmedModels } from './codex-confirmed.mjs';
import { createCodexSyncRecords } from './codex-sync-records.mjs';

const [a, b] = ['a', 'b'].map(letter => letter.repeat(64));
const allow = () => {};
const unchanged = { notes: 0, confirmed: 0, results: 0, conflicts: 0 };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-records-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, records: createCodexSyncRecords(dir) };
}
function result(account = a, end = 30) {
  const model = 'fixture-model';
  return {
    account, model, effort: 'high', start: 10, end, phase: 'ready', text: '<svg></svg>',
    prompt: '创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件',
    service: 'codex-sub-' + createHash('sha256').update(account + '\0' + model).digest('hex').slice(0, 40),
    tools: [{ index: 1, name: 'fixture.lookup', state: 'completed' }],
  };
}

test('existing note mtime and revision survive synchronization, with a private copy before replacement', t => {
  const { dir, records } = fixture(t);
  const path = join(dir, 'codex-note-' + a + '.md');
  const local = accountNote(dir, a, { revision: '0', markdown: '**local**\r\n' });
  const date = new Date(1700000000100);
  utimesSync(path, date, date);
  const id = a;
  const note = { markdown: 'new', updatedAt: date.getTime() + 1 };
  const rows = [{ id, note }];
  assert.deepEqual(records.read([id]), [{ id, note: { markdown: local.markdown, updatedAt: date.getTime() } }]);
  assert.deepEqual(records.merge(rows, [id], allow), { ...unchanged, notes: 1, conflicts: 1 });
  assert.deepEqual(createCodexSyncRecords(dir).read([id]), rows);
  assert.throws(() => accountNote(dir, id, local), /NOTE_CHANGED/);
  const backup = readdirSync(dir).map(name => join(dir, name)).find(file => file !== path);
  assert.equal(readFileSync(backup, 'utf8'), local.markdown);
  if (process.platform !== 'win32') assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.deepEqual(records.merge(rows, [id], allow), unchanged);
  for (const next of [{ ...note, markdown: ' ', updatedAt: Date.now() }, { markdown: 'older', updatedAt: 1 }]) {
    assert.deepEqual(records.merge([{ id, note: next }], [id], allow), unchanged);
  }
  assert.deepEqual(records.read([id]), rows);
  assert.equal(readdirSync(dir).length, 2);
});

test('an empty local note does not erase the other copy and newer equal content advances its time', t => {
  const { records, dir } = fixture(t);
  accountNote(dir, a, { revision: '0', markdown: '' });
  for (const updatedAt of [100, 300]) {
    const note = { markdown: 'same', updatedAt };
    assert.deepEqual(records.merge([{ id: a, note }], [a], allow), { ...unchanged, notes: 1 });
    assert.deepEqual(records.read([a]), [{ id: a, note }]);
  }
  assert.equal(readdirSync(dir).length, 1);
});

test('note length respects Unicode code points and cannot silently replace a malformed surrogate', t => {
  const { records } = fixture(t);
  const note = { markdown: '\u{1F4DD}'.repeat(8192), updatedAt: 100 };
  assert.equal(records.merge([{ id: a, note }], [a], allow).notes, 1);
  for (const markdown of [note.markdown + 'a', '\ud800']) {
    assert.deepEqual(records.merge([{ id: a, note: { markdown, updatedAt: 200 } }], [a], allow), unchanged);
  }
  assert.deepEqual(records.read([a]), [{ id: a, note }]);
});

test('two peers converge for simultaneous edits and refuse stale editor revisions', t => {
  const left = fixture(t);
  const right = fixture(t);
  const ids = [a];
  const updatedAt = 100;
  left.records.merge([{ id: a, note: { markdown: 'left', updatedAt } }], ids, allow);
  right.records.merge([{ id: a, note: { markdown: 'right', updatedAt } }], ids, allow);
  const leftState = left.records.read(ids);
  const rightState = right.records.read(ids);
  const edit = accountNote(left.dir, a);
  const first = left.records.merge(rightState, ids, allow);
  const second = right.records.merge(leftState, ids, allow);
  assert.equal(first.conflicts + second.conflicts, 1);
  assert.deepEqual(left.records.read(ids), right.records.read(ids));
  assert.throws(() => accountNote(left.dir, a, edit), /NOTE_CHANGED/);
  assert.deepEqual(left.records.merge(right.records.read(ids), ids, allow), unchanged);
  assert.deepEqual(right.records.merge(left.records.read(ids), ids, allow), unchanged);
});

test('confirmed evidence merges by account and model, with no effect on another account or local success', t => {
  const { records, dir } = fixture(t);
  confirmedModels(dir).record(b, 'other');
  const confirmed = JSON.parse('{"one":2,"two":5,"bad model":7,"constructor":8,"__proto__":9,"secret":"private"}');
  const rows = [{ id: a, confirmed }, { id: b, confirmed }];
  assert.deepEqual(records.merge(rows, new Set([a]), allow), { ...unchanged, confirmed: 2 });
  assert.deepEqual(records.merge([{ id: a, confirmed: { one: 4, two: 1 } }], [a], allow), { ...unchanged, confirmed: 1 });
  assert.deepEqual(confirmedModels(dir).list(b), ['other']);
  assert.deepEqual(confirmedModels(dir).list(a), ['one', 'two']);
  assert.deepEqual(records.read([a, a]), [{ id: a, confirmed: { one: 4, two: 5 } }]);
  assert.deepEqual(records.merge(records.read([a]), [a], allow), unchanged);
});

test('browser and peer snapshots retain newest end per account and only public fields', t => {
  const { records, dir } = fixture(t);
  const sample = result();
  const extra = { ...sample, name: 'private', html: 'untrusted', token: 'private',
    tools: [{ ...sample.tools[0], arguments: 'private' }] };
  assert.equal(records.saveHistory([extra, result(b)], [a, b], allow), 2);
  assert.deepEqual(records.history([a]), [sample]);
  assert.doesNotMatch(readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join(''), /untrusted|private/);
  const latest = { ...result(a, 40), start: 1 };
  assert.deepEqual(records.merge([{ id: a, pelican: latest }], [a], allow), { ...unchanged, results: 1 });
  assert.equal(records.saveHistory([sample], [a], allow), 0);
  assert.deepEqual(createCodexSyncRecords(dir).read([a]), [{ id: a, pelican: latest }]);
  assert.deepEqual(records.read([b]), [{ id: b, pelican: result(b) }]);
});

test('terminal failures and browser cancellation can contain no output and never imply confirmation', t => {
  const { records } = fixture(t);
  for (const [index, phase] of ['error', 'stopped', 'recovered'].entries()) {
    const row = { ...result(a, 50 + index), phase, text: phase === 'recovered' ? '<svg></svg>' : '',
      reason: 'fixture', tools: [{ index: 90, name: 'tool:fixture', state: 'reported' }] };
    assert.equal(records.saveHistory([row], [a], allow), 1);
    assert.deepEqual(records.read([a]), [{ id: a, pelican: row }]);
  }
});

test('invalid, oversized, mismatched and nonterminal snapshots never replace a result', t => {
  const { records } = fixture(t);
  const valid = result();
  const [tool] = valid.tools;
  for (const patch of [
    { account: b }, { service: result(b).service }, { model: 'different' }, { prompt: 'other' },
    { phase: 'output' }, { start: -1 }, { end: 1 }, { end: 1.5 }, { effort: 'max' },
    { tools: null }, { tools: Array(65).fill(tool) }, { tools: [{ ...tool, name: '<script>' }] },
    { tools: [{ ...tool, state: 'unknown' }] }, { text: 'x'.repeat(1024 * 1024 + 1) },
    { reason: 'x'.repeat(1025) }, { text: '' },
  ]) {
    const pelican = { ...valid, ...patch };
    assert.throws(() => records.saveHistory([valid, pelican], [a], allow), /INVALID/);
    assert.deepEqual(records.merge([{ id: a, pelican }], [a, b], allow), unchanged);
  }
  assert.deepEqual(records.merge([{ id: a, pelican: result(b) }, { id: b, pelican: valid }], [a, b], allow), unchanged);
  assert.deepEqual(records.history([a, b]), []);
});

test('clearing is scoped and local, late tabs and stale peers cannot undo it', t => {
  const { dir, records } = fixture(t);
  records.saveHistory([result(), result(b)], [a, b], allow);
  assert.equal(records.saveHistory([], [a], allow, 'clear'), 1);
  const restarted = createCodexSyncRecords(dir);
  assert.deepEqual(restarted.history([a, b]), [result(b)]);
  assert.deepEqual(restarted.read([a]), [{ id: a }]);
  const cleared = restarted.clearedThrough([a, b]);
  assert.ok(cleared[a] >= 30);
  assert.equal(cleared[b], undefined);
  assert.deepEqual(restarted.merge([{ id: a, pelican: result() }], [a], allow), unchanged);
  assert.equal(restarted.saveHistory([result(a, cleared[a])], [a], allow), 0);
  assert.equal(restarted.saveHistory([result(a, cleared[a] + 1)], [a], allow), 1);
});

test('unauthorized input and IDs outside the roster cannot write any local files', t => {
  const { dir, records } = fixture(t);
  const deny = () => { throw Error('DENIED'); };
  const rows = [{ id: a, note: { markdown: 'fixture', updatedAt: 100 }, confirmed: { trial: 1 }, pelican: result() }];
  assert.throws(() => records.merge(rows, [a], deny), /DENIED/);
  assert.throws(() => records.saveHistory([result()], [a], deny), /DENIED/);
  assert.throws(() => records.saveHistory([], [a], deny, 'clear'), /DENIED/);
  assert.deepEqual(records.merge(rows, [b], allow), unchanged);
  for (const note of [{ markdown: 'a'.repeat(8193), updatedAt: 1 }, { markdown: 'a', updatedAt: NaN }]) {
    assert.deepEqual(records.merge([{ id: a, note }], [a], allow), unchanged);
  }
  assert.deepEqual(records.read(['../invalid', '']), []);
  assert.deepEqual(readdirSync(dir), []);
});

test('clearing an unmigrated account guards against a late first upload', t => {
  const { records } = fixture(t);
  assert.equal(records.saveHistory([], [a], allow, 'clear'), 0);
  assert.equal(records.saveHistory([result(), result(b)], [a, b], allow), 1);
  assert.deepEqual(records.history([a, b]), [result(b)]);
  assert.deepEqual(records.merge([{ id: b, clearedAt: Date.now() }], [a, b], allow), unchanged);
  assert.deepEqual(records.history([b]), [result(b)]);
});
