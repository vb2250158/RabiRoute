import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexQuotaEvidence, createCodexQuotaOperation } from './codexQuotaOperation.js';

function fixture() {
  const owner = new AbortController();
  let clock = 1000, calls = 0;
  const evidence = createCodexQuotaEvidence(owner.signal, () => clock);
  const headers = { host: '127.0.0.1:31234', 'sec-fetch-site': 'same-origin' };
  const run = async (callback: () => Promise<unknown>, signal?: AbortSignal) => {
    const operation = createCodexQuotaOperation(async () => { calls++; return callback(); }, owner.signal, evidence);
    return operation.handler({ request: { headers, socket: { remoteAddress: '127.0.0.1' } }, signal } as Parameters<typeof operation.handler>[0]);
  };
  return { evidence, run, owner, headers, calls: () => calls, advance: (ms: number) => { clock += ms; } };
}
const valid = async () => ({ rateLimits: { primary: { usedPercent: 100 }, secondary: { usedPercent: -1 }, name: 'never retain me' } });

test('directory never calls the account endpoint and remembers only fresh, scoped evidence', async () => {
  const f = fixture();
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'unchecked' } });
  assert.equal(f.calls(), 0);
  assert.equal((await f.run(valid)).status, 200);
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'ready' } });
  assert.equal(f.calls(), 1);
  assert.deepEqual(fixture().evidence.inspect(), { quota: { state: 'unchecked' } });
  f.advance(300000);
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'unchecked' } });
  await f.run(async () => ({}));
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'failed' } });
  await f.run(valid);
  assert.equal((await f.run(async () => { throw new Error('unavailable'); })).status, 503);
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'failed' } });
  f.owner.abort();
  assert.throws(() => f.evidence.inspect(), { name: 'AbortError' });
});

test('rejection, cancellation, and stale responses cannot overwrite a newer read', async () => {
  const f = fixture();
  f.headers['sec-fetch-site'] = 'cross-site';
  assert.equal((await f.run(valid)).status, 403);
  assert.equal(f.calls(), 0);
  f.headers['sec-fetch-site'] = 'same-origin';
  let finish!: (value: unknown) => void;
  const previous = new Promise<unknown>(resolve => { finish = resolve; });
  const first = f.run(() => previous);
  await f.run(valid);
  finish({});
  await first;
  const stop = new AbortController();
  await assert.rejects(f.run(async () => { stop.abort(); return {}; }, stop.signal), { name: 'AbortError' });
  const revoked = await f.run(async () => { f.headers['sec-fetch-site'] = 'cross-site'; return {}; });
  assert.equal(revoked.status, 403);
  assert.deepEqual(f.evidence.inspect(), { quota: { state: 'ready' } });
});
