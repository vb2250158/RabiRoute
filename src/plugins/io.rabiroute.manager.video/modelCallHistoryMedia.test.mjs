import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createModelCallHistory } from './modelCallStore.mjs';
import { modelCallActivity, modelCallDetail, modelCallPage } from './modelCallPage.mjs';
import { apiMediaStorage, maintainApiMedia, saveApiMediaLimit } from './modelMediaRetention.mjs';

async function temporaryState(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'rabi-model-calls-test-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test('call filters apply before pagination and details retain only attribution and usage', async t => {
  const root = await temporaryState(t);
  const history = createModelCallHistory(root, error => { throw error; });
  const dependencies = { history, service: { jobs: new Map(), catalog: { models: [] } }, keyNames: new Map() };
  try {
    for (const [id, status] of [['old', 'succeeded'], ['middle', 'failed'], ['new', 'succeeded']]) {
      history.start({ source: 'api', caller: '项目甲', model: 'sample', connection: '团队 API',
        channel: '/chat/completions', kind: 'llm', callerIp: id === 'new' ? '192.0.2.42' : undefined, prompt: 'never store this' },
      { id, startedAt: '2025-01-01T00:00:00.000Z' })(status, { inputTokens: 100, outputTokens: 18, cachedTokens: 12 });
    }
    const filter = { source: 'api', kind: 'llm', status: 'succeeded', query: '项目甲', limit: 1 };
    const first = modelCallPage(dependencies, filter);
    assert.equal(first.items[0].id, 'old');
    const second = modelCallPage(dependencies, { ...filter, cursor: first.nextCursor });
    assert.equal(second.items[0].id, 'new');
    assert.equal(second.items[0].callerIp, undefined);
    assert.equal(modelCallDetail(dependencies, 'new').callerIp, '192.0.2.42');
    assert.throws(() => modelCallPage(dependencies, { ...filter, status: 'failed', cursor: first.nextCursor }), /分页/);
    const detail = modelCallDetail(dependencies, 'old');
    assert.equal(detail.connection, '团队 API');
    assert.equal(detail.channel, '/chat/completions');
    assert.equal(detail.callerIp, undefined);
    assert.deepEqual(detail.usage, { inputTokens: 100, outputTokens: 18, cachedTokens: 12 });
    assert.ok(!JSON.stringify(detail).includes('never store this'));
  } finally { history.close(); }
});

test('media caller IP is visible in the call detail only', () => {
  const job = { id: 'image-1', model: 'example', externalModelKeyId: 'key', modelCall: { callerIp: '2001:db8::42' } };
  const dependencies = { service: { jobs: new Map([[job.id, job]]), catalog: { models: [], states: {} },
    view: () => ({ mediaKind: 'image' }) }, keyNames: new Map() };
  assert.equal(modelCallDetail(dependencies, job.id).callerIp, '2001:db8::42');
  assert.equal(modelCallPage(dependencies, {}).items[0].callerIp, undefined);
});

test('media call details show library model metadata and retained settings without private inputs', () => {
  const native = { id: 'native', model: 'video-model', workflowId: 'turbo', width: 768, height: 432, frames: 41,
    generateAudio: false, samplingSteps: 8, firstFrame: 'raw-frame', prompt: 'private text', createdAt: '2026-01-01T00:00:00Z' };
  const hosted = { id: 'hosted', model: 'api:custom-h3', workflowId: 'minimax_h3_lightx2v', createdAt: '2026-01-01T00:01:00Z',
    callSettings: { duration: 5, resolution: '768p竖', seed: 12, first_frame: 'private-url', prompt: 'private text' } };
  const dependencies = { service: { jobs: new Map([[native.id, native], [hosted.id, hosted]]),
    catalog: { models: [{ id: native.model, label: 'The library label' }], states: {} }, view: () => ({ mediaKind: 'video' }) },
    keyNames: new Map() };
  const detail = modelCallDetail(dependencies, 'native');
  assert.equal(detail.catalogModelName, 'The library label');
  assert.deepEqual(detail.parameters, { workflowId: 'turbo', width: 768, height: 432, frames: 41,
    samplingSteps: 8, generateAudio: false, firstFrame: true });
  const auto = modelCallDetail(dependencies, 'hosted');
  assert.equal(auto.catalogModelId, 'minimax_h3_lightx2v');
  assert.equal(auto.catalogModelName, 'H3首尾帧生成视频');
  assert.deepEqual(auto.parameters, { duration: 5, resolution: '768p竖', seed: 12 });
  assert.equal(modelCallPage(dependencies, { query: 'minimax_h3_lightx2v' }).items[0].parameters, undefined);
});

test('call activity lists the actual queue and provider step progress independently of historical pages', () => {
  const scope = { externalModelKeyId: 'key', model: 'video-model', modelCall: { callerIp: '192.0.2.4' } };
  const jobs = [
    { ...scope, id: 'running', status: 'running', startedAt: '2026-01-03T03:00:00Z', createdAt: '2026-01-03T02:50:00Z',
      progressStage: '采样', progressValue: 7, progressMax: 20, progressUnit: '步' },
    { ...scope, id: 'first-in-queue', status: 'queued', createdAt: '2026-01-03T03:02:00Z', externalModelKeyId: undefined },
    { ...scope, id: 'next-api-job', status: 'queued', createdAt: '2026-01-03T03:03:00Z' },
    { ...scope, id: 'finished', status: 'succeeded', createdAt: '2026-01-03T05:00:00Z' },
  ];
  const service = { jobs: new Map(jobs.map(job => [job.id, job])), catalog: { models: [], states: {} }, view: () => ({ mediaKind: 'video' }) };
  const dependencies = { service, keyNames: new Map([['key', 'API calls']]) };
  const page = modelCallActivity(dependencies, { source: 'api', kind: 'video' });
  assert.deepEqual(page.items.map(row => row.id), ['running', 'next-api-job']);
  assert.equal(page.items[1].queuePosition, 2);
  assert.equal(page.items[1].progressStage, undefined);
  assert.equal(page.items[0].executionStartedAt, jobs[0].startedAt);
  assert.deepEqual([page.items[0].progressStage, page.items[0].progressValue, page.items[0].progressMax], ['采样', 7, 20]);
  assert.equal(page.items[0].callerIp, undefined);
  assert.equal(modelCallActivity(dependencies, { limit: 1 }).hasMore, true);
  assert.deepEqual(modelCallActivity(dependencies, { status: 'queued' }).items.map(row => row.queuePosition), [1, 2]);
});

test('unlimited retention preserves previous files and the cap evicts oldest media without dropping receipt metadata', async t => {
  const root = await temporaryState(t);
  const old = { id: 'old', output: 'old.png', createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:02:00Z', startedAt: '2025-01-01T00:01:00Z', externalModelKeyId: 'key', status: 'succeeded' };
  const latest = { ...old, id: 'latest', output: 'latest.mp4', createdAt: '2025-01-02T00:00:00Z' };
  const unrelated = { ...old, id: 'workbench', output: 'workbench.mp4', externalModelKeyId: undefined };
  for (const job of [old, latest, unrelated]) await fs.writeFile(path.join(root, job.output), Buffer.alloc(4));
  const service = {
    runtime: { stateRoot: root }, catalog: { states: { succeeded: { terminal: true } } }, ownsJobState: true,
    jobs: new Map([old, latest, unrelated].map(job => [job.id, job])),
    outputPath: job => fs.realpath(path.join(root, job.output)),
    exclusive: action => action(),
    async save(_job, _access, { preserveUpdatedAt }) { assert.equal(preserveUpdatedAt, true); }
  };
  const guard = { assert() {}, beforeMutation() {} };
  await maintainApiMedia(service);
  assert.deepEqual(await apiMediaStorage(service), { maxBytes: null, usedBytes: 8 });
  assert.deepEqual(await saveApiMediaLimit(service, 4, guard), { maxBytes: 4, usedBytes: 4 });
  await assert.rejects(fs.stat(path.join(root, old.output)), { code: 'ENOENT' });
  await fs.access(path.join(root, latest.output));
  await fs.access(path.join(root, unrelated.output));
  assert.deepEqual(service.jobs.get('old'), { ...old, output: undefined, outputPurged: true });
});
