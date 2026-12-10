import assert from 'node:assert/strict';
import test from 'node:test';
import { activeCallSeconds, callStageProgress, formatModelCallDuration, legacyMatches } from '../../src/plugins/io.rabiroute.manager.core/web/components/modelCallActivity';

const call = { kind: 'video', startedAt: '2026-12-09T12:00:00Z', executionStartedAt: '2026-12-09T12:02:00Z' };
const now = Date.parse('2026-12-09T12:02:12Z');

test('elapsed labels retain seconds and carry rounding across minute and hour boundaries', () => {
  const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
  const cases = [
    [4.4, '4.4 s'],
    [59.949, '59.9 s'],
    [59.95, '1 m 0 s'],
    [60, '1 m 0 s'],
    [308.4, '5 m 8.4 s'],
    [3599.949, '59 m 59.9 s'],
    [3599.95, '1 h 0 m 0 s'],
    [3600, '1 h 0 m 0 s'],
    [3669.4, '1 h 1 m 9.4 s'],
  ] as const;
  for (const [seconds, label] of cases) {
    assert.equal(formatModelCallDuration(seconds, number), label);
  }
});

test('waiting and running count from distinct timestamps', () => {
  assert.equal(activeCallSeconds({ ...call, status: 'queued' }, now), 132);
  assert.equal(activeCallSeconds({ ...call, status: 'running' }, now), 12);
  assert.equal(activeCallSeconds({ ...call, kind: 'llm', status: 'running', executionStartedAt: undefined }, now), 132);
  assert.equal(activeCallSeconds({ ...call, status: 'running', executionStartedAt: undefined }, now), undefined);
  assert.equal(activeCallSeconds({ ...call, status: 'succeeded' }, now), undefined);
});

test('stage progress requires reported steps and ignores stale progress from queued jobs', () => {
  assert.deepEqual(callStageProgress({ ...call, status: 'running', progressValue: 3, progressMax: 20 }),
    { value: 3, max: 20, percent: 15 });
  assert.equal(callStageProgress({ ...call, status: 'queued', progressValue: 3, progressMax: 20 }), undefined);
  assert.equal(callStageProgress({ ...call, status: 'running', progressValue: 0, progressMax: 0 }), undefined);
});

test('legacy history can still filter available queued and running records locally', () => {
  const row = { id: 'fixture', status: 'queued', kind: 'video', source: 'api', caller: 'Alpha',
    model: 'Sample', provider: 'ComfyUI', reference: '', device: 'Elysia' };
  assert.equal(legacyMatches(row, new URLSearchParams('kind=video&status=queued&q=alpha')), true);
  assert.equal(legacyMatches(row, new URLSearchParams('kind=video&status=running')), false);
  assert.equal(legacyMatches({ ...row, status: 'succeeded' }, new URLSearchParams()), false);
});
