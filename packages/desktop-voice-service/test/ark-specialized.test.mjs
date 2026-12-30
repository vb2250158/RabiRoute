import test from 'node:test';
import assert from 'node:assert/strict';
import { invokeArkSpecialized, supportsArkSpecialized } from '../src/ark-specialized.mjs';

const base = 'https://ark.cn-beijing.volces.com/api/v3/';
const key = 'synthetic-fixture-credential';
const taskId = 'cgt-20261230-task_01';
const image = 'data:image/png;base64,AQID';
const audio = 'data:audio/wav;base64,BAUG';
const video = 'data:video/mp4;base64,BwgJ';
const download = 'https://fixture.example.test/result?signature=temporary';
const text = { type: 'text', text: '海面' };
const picture = { type: 'image_url', image_url: { url: image } };
const movie = { type: 'video_url', video_url: { url: video } };
const sound = { type: 'audio_url', audio_url: { url: audio } };
const models = {
  image: ['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-4-0-20260415'],
  video: ['doubao-seedance-2-6-261215', 'doubao-seedance-2-6-flash-261215', 'doubao-seedance-2-5-260628',
    'doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast-260128',
    'doubao-seedance-2-0-260128', 'doubao-seedance-1-0-pro-fast-251015'],
  '3d': ['doubao-seed3d-2-0-260328', 'hitem3d-2-0-251223', 'hyper3d-gen2-260112'],
  audio: ['doubao-seed-audio-1-5-261128'],
  embedding: ['doubao-embedding-text-240515', 'doubao-embedding-text-240715', 'doubao-embedding-large-text-240915',
    'doubao-embedding-large-text-250515', 'doubao-embedding-vision-250328'],
  'multimodal-embedding': ['doubao-embedding-vision-251215', 'doubao-embedding-vision-250615',
    'doubao-embedding-vision-250328', 'doubao-embedding-vision-241215'],
  translation: ['doubao-seed-translation-250915'],
};
const samples = {
  image: [{ prompt: '海面' }, 'images/generations', { data: [{ url: download, size: '2048x2048' }] }],
  video: [{ content: [text] }, 'contents/generations/tasks', { id: taskId }],
  '3d': [{ content: [picture] }, 'contents/generations/tasks', { id: taskId }],
  audio: [{ content: [text] }, 'contents/generations', { content: { audios: [{ url: download }] } }],
  embedding: [{ input: ['first', 'second'] }, 'embeddings', { data: [{ index: 0, embedding: [0.1, -1] }, { index: 1, embedding: [1, -2] }] }],
  'multimodal-embedding': [{ input: [text, picture] }, 'embeddings/multimodal', { data: { object: 'embedding', embedding: [0.5, -1] } }],
  translation: [{ text: '海面', translation_options: { target_language: 'en', source_language: 'zh' } }, 'responses',
    { status: 'completed', output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text: 'Sea surface' }] }] }],
};
const request = (operation, options = {}) => invokeArkSpecialized({
  operation, model: models[operation][0], parameters: samples[operation][0],
  resolveCredential: () => key, fetcher: async () => Response.json(samples[operation][2]), ...options,
});
const expectCode = (job, code) => assert.rejects(job, { message: 'MODEL_SERVICE_ARK_' + code });

test('all 25 specialised model versions select their documented routes and only those routes', async () => {
  const ids = new Set(Object.values(models).flat());
  assert.equal(ids.size, 25);
  let requests = 0;
  for (const [operation, allowed] of Object.entries(models)) {
    for (const id of ids) assert.equal(supportsArkSpecialized(operation, id), allowed.includes(id));
    const [parameters, route, expected] = samples[operation];
    for (const model of allowed) {
      let credentialUrl, actual;
      const result = await request(operation, { model, resolveCredential(url) { credentialUrl = url; return key; },
        fetcher: async (url, init) => {
          requests++;
          actual = { url, init };
          return Response.json({ ...expected, user: 'private', account_id: 'private', api_key: key, debug: { authorization: key } });
        } });
      assert.equal(credentialUrl, base + 'chat/completions');
      assert.equal(actual.url, base + route);
      assert.equal(actual.init.method, 'POST');
      assert.equal(actual.init.redirect, 'error');
      assert.equal(actual.init.headers.Authorization, 'Bearer ' + key);
      assert.ok(actual.init.signal instanceof AbortSignal);
      const body = JSON.parse(actual.init.body);
      if (operation === 'translation') assert.deepEqual(body, { model, store: false, stream: false, input: [
        { role: 'user', content: [{ type: 'input_text', ...parameters }] },
      ] });
      else assert.deepEqual(body, { ...parameters, model });
      assert.deepEqual(result, expected);
    }
  }
  assert.equal(requests, 26);
  for (const invalid of ['__proto__', 'constructor', '', 'chat', null, []]) {
    assert.equal(supportsArkSpecialized(invalid, 'doubao-seed-translation-250915'), false);
  }
});

test('video and 3D GET use only a bound task id and verify both response id and model', async () => {
  for (const operation of ['video', '3d']) {
    const model = models[operation][0], field = operation === 'video' ? 'video_url' : 'file_url';
    const expected = { id: taskId, model, status: 'succeeded', content: { [field]: download }, usage: { total_tokens: 123 } };
    const query = result => request(operation, { taskId, parameters: {}, fetcher: async () => Response.json(result) });
    let read;
    assert.deepEqual(await request(operation, { taskId, parameters: undefined, fetcher: async (url, init) => {
      read = { url, init };
      return Response.json({ ...expected, user: 'private', content: { ...expected.content, debug: key } });
    } }), expected);
    assert.equal(read.url, base + 'contents/generations/tasks/' + taskId);
    assert.equal(read.init.method, 'GET');
    assert.ok(!Object.hasOwn(read.init, 'body'));
    assert.equal(read.init.redirect, 'error');
    await expectCode(query({ ...expected, id: 'cgt-other' }), 'TASK_MISMATCH');
    await expectCode(query({ ...expected, model: 'other' }), 'TASK_MISMATCH');
    await expectCode(query({ ...expected, model: undefined }), 'TASK_MISMATCH');
    assert.deepEqual(await query({ id: taskId, model, status: 'running' }), { id: taskId, model, status: 'running' });
    assert.deepEqual(await query({ id: taskId, model, status: 'failed', error: { message: key } }),
      { id: taskId, model, status: 'failed' });
  }
});

test('native specialised media, 3D control strings and vector options pass through unchanged', async () => {
  for (const [operation, parameters, index = 0] of [
    ['image', { prompt: '海面', image: [image], size: '1.5K', output_format: 'png', response_format: 'url', watermark: true }],
    ['image', { prompt: '海面', image, size: '2048x1024', response_format: 'b64_json' }],
    ['video', { content: [text, { ...picture, role: 'reference_image' }, { ...movie, role: 'reference_video' },
      { ...sound, role: 'reference_audio' }], duration: 12, ratio: '16:9', resolution: '720p', generate_audio: true, return_last_frame: true }],
    ['video', { content: [text, { ...picture, role: 'first_frame' }, { ...picture, role: 'last_frame' }] }],
    ['3d', { content: [picture, { type: 'text', text: '--subdivisionlevel medium --fileformat glb' }] }],
    ['3d', { content: [picture], subdivision_level: 'medium', file_format: 'usd' }],
    ['3d', { content: [picture, { type: 'text', text: '--ff 2 --resolution 1536pro' }] }, 1],
    ['3d', { content: [{ type: 'text', text: 'A wooden boat --ff glb' }] }, 2],
    ['audio', { content: [text, { ...sound, role: 'reference_audio' }], output_format: 'wav',
      audio_config: { sample_rate: 44100, pitch_rate: 2, loudness_rate: 5, speech_rate: 0 }, include: ['subtitles.srt'] }],
    ['audio', { content: [text, { ...sound, role: 'separate_audio' }] }],
    ['audio', { content: [{ ...movie, role: 'dubbing_video' }], dubbing_config: { target_language: 'en' }, include: ['video_url'] }],
    ['embedding', { input: '海面', encoding_format: 'base64' }],
    ['multimodal-embedding', { input: [text, { type: 'video_url', video_url: { url: video, fps: 2 } }], dimensions: 1024 }],
  ]) {
    const model = models[operation][index];
    let body;
    await request(operation, { parameters, model, fetcher: async (_, init) => {
      body = JSON.parse(init.body);
      return Response.json(samples[operation][2]);
    } });
    assert.deepEqual(body, { ...parameters, model });
  }
});

test('Seedream and Seedance controls match the selected version before sending', async () => {
  let calls = 0;
  for (const [operation, index, parameters] of [
    ['image', 0, { prompt: 'x', image: Array(11).fill(image) }],
    ['image', 1, { prompt: 'x', output_format: 'png', background: 'transparent' }],
    ['image', 2, { prompt: 'x', size: '4K' }],
    ['image', 3, { prompt: 'x', output_format: 'jpeg' }],
    ['video', 0, { content: [text], resolution: '480p' }],
    ['video', 0, { content: [picture], ratio: '16:9' }],
    ['video', 1, { content: [text], resolution: '4k' }],
    ['video', 3, { content: [text], resolution: '1080p' }],
    ['video', 4, { content: [text], duration: 16 }],
    ['video', 7, { content: [text], generate_audio: true }],
    ['3d', 0, { content: [picture, { type: 'text', text: '--fileformat fbx' }] }],
    ['3d', 1, { content: [picture], file_format: 'glb' }],
  ]) await expectCode(request(operation, { model: models[operation][index], parameters,
    resolveCredential() { calls++; return key; } }), 'INPUT_INVALID');
  assert.equal(calls, 0);
});

test('invalid model, routing overrides, callbacks, external references and nested fields never reach credential lookup', async () => {
  let lookups = 0;
  const blocked = (operation, options) => request(operation, { ...options, resolveCredential() { lookups++; return key; } });
  for (const model of ['doubao-seed-2-2-turbo-261215', 'ep-custom', 'doubao-seedream-5-5-261028/../models', {}, null]) {
    await expectCode(blocked('image', { model }), 'MODEL_MISMATCH');
  }
  for (const id of [null, '', 'cgt-', 'cgt-../x', 'cgt-x?model=y', 'cgt-f%2fb', 'cgt-a/../../', 'cgt-' + 'x'.repeat(125), 'other']) {
    await expectCode(blocked('video', { taskId: id, parameters: {} }), 'TASK_MISMATCH');
  }
  await expectCode(blocked('audio', { taskId, parameters: {} }), 'TASK_MISMATCH');
  await expectCode(blocked('video', { taskId }), 'INPUT_INVALID');
  for (const operation of Object.keys(samples)) {
    for (const field of ['model', 'endpoint', 'url', 'callback_url', 'taskId', 'user', 'user_id', 'api_key', 'tool_choice',
      'tools', 'authorization', 'store', 'file_id', 'path', 'headers', 'credentials', 'input_file', 'stream', 'toJSON', '__proto__']) {
      await expectCode(blocked(operation, { parameters: { ...samples[operation][0], [field]: 'extra' } }), 'INPUT_INVALID');
    }
  }
  for (const value of ['file:///tmp/input.png', 'C:\\private.png', '/home/private.png', '\\\\server\\private.png', 'asset://private',
    'https://host.example.test/input.png', 'http://localhost/x', 'data:image/png;base64,', 'data:image/png;base64,???',
    'data:image/png;base64,AQID\n', 'data:text/plain;base64,AQID', audio, video]) {
    await expectCode(blocked('image', { parameters: { prompt: 'x', image: value } }), 'INPUT_INVALID');
    await expectCode(blocked('3d', { parameters: { content: [{ type: 'image_url', image_url: { url: value } }] } }), 'INPUT_INVALID');
  }
  for (const [operation, parameters] of [
    ['image', { prompt: ' ', size: '1K' }], ['image', { prompt: 'test', size: '1x0' }],
    ['image', { prompt: 'x', image: new Array(3) }], ['image', Object.create({ prompt: 'x' })],
    ['video', { content: [{ ...text, role: 'reference_image' }] }],
    ['video', { content: [{ type: 'text', text: '海面 --duration 200' }] }],
    ['video', { content: [text], duration: 31 }], ['video', { content: [text], generate_audio: 'true' }],
    ['video', { content: [{ type: 'image_url', image_url: { url: image, callback_url: download } }] }],
    ['video', { content: [text, { ...sound, role: 'reference_audio' }] }],
    ['audio', { content: [text], audio_config: { sample_rate: 12000 } }],
    ['audio', { content: [text], audio_config: { api_key: key } }],
    ['audio', { content: [text, { ...sound, role: 'reference_audio' }, { ...picture, role: 'reference_image' }] }],
    ['3d', { content: [text] }], ['3d', { content: [picture, { type: 'text', text: '--callback_url example' }] }],
    ['embedding', { input: [] }], ['embedding', { input: ['x', ' '] }], ['embedding', { input: '很'.repeat(34000) }],
    ['embedding', { input: 'x', dimensions: 2048 }], ['multimodal-embedding', { input: [sound] }],
    ['multimodal-embedding', { input: [text], dimensions: 1 }],
    ['translation', { text: 'x', translation_options: { target_language: 'en', source_language: 'zh', url: download } }],
    ['translation', { text: 'x', translation_options: {} }], ['translation', { text: 'x', translation_options: { target_language: '/' } }],
  ]) await expectCode(blocked(operation, { parameters }), 'INPUT_INVALID');
  await expectCode(blocked('multimodal-embedding', { model: 'doubao-embedding-vision-250328',
    parameters: { input: [text], dimensions: 1024 } }), 'INPUT_INVALID');
  assert.equal(lookups, 0);
});

test('failures do not retry, reveal upstream text or leak credentials in any accepted field', async () => {
  let calls = 0;
  for (const [status, code] of [[401, 'FORBIDDEN'], [403, 'FORBIDDEN'], [408, 'TIMEOUT'], [429, 'RATE_LIMITED'],
    [504, 'TIMEOUT'], [302, 'UPSTREAM_ERROR'], [500, 'UPSTREAM_ERROR']]) {
    await expectCode(request('embedding', { fetcher: async () => {
      calls++;
      return new Response(key, { status, headers: { location: download } });
    } }), code);
  }
  assert.equal(calls, 7);
  await expectCode(request('3d', { taskId, parameters: {}, fetcher: async () => new Response(key, { status: 404 }) }), 'TASK_MISMATCH');
  await expectCode(request('image', { fetcher: async () => { throw Error(key); } }), 'UPSTREAM_ERROR');
  await expectCode(request('image', { fetcher: async () => Response.json({ error: { message: key } }) }), 'UPSTREAM_ERROR');
  await expectCode(request('image', { fetcher: async () => Response.json({ data: [{ url: download + key }] }) }), 'RESPONSE_INVALID');
  await expectCode(request('image', { fetcher: async () => Response.json({ data: [{ url: 'file:///private.png' }] }) }), 'RESPONSE_INVALID');
  await expectCode(request('image', { fetcher: async () => new Response('not JSON ' + key) }), 'RESPONSE_INVALID');
  await expectCode(request('translation', { fetcher: async () => Response.json({ status: 'incomplete', output: [] }) }), 'UPSTREAM_ERROR');
  await expectCode(request('embedding', { fetcher: async () => Response.json({ data: [{ embedding: [key] }] }) }), 'RESPONSE_INVALID');
  await expectCode(request('embedding', { fetcher: async () => Response.json({ ...samples.embedding[2], model: 'another' }) }), 'MODEL_MISMATCH');
  for (const resolveCredential of [() => '', () => 'line\nbreak', () => 'ck_other', () => { throw Error(key); }]) {
    await expectCode(request('embedding', { resolveCredential, fetcher: async () => { calls++; } }), 'CREDENTIAL_REQUIRED');
  }
  assert.equal(calls, 7);
});

test('response limits apply to both Content-Length and actual streamed bytes and release the reader', async () => {
  for (const declared of [true, false]) {
    let cancelled = 0;
    const response = new Response(new ReadableStream({
      start(controller) {
        if (!declared) {
          controller.enqueue(new Uint8Array(2 * 1024 * 1024));
          controller.enqueue(Uint8Array.of(0));
        }
      },
      cancel() { cancelled++; },
    }), { headers: declared ? { 'content-length': String(4 * 1024 * 1024) } : {} });
    await expectCode(request('audio', { fetcher: async () => response }), 'RESPONSE_LIMIT');
    assert.equal(cancelled, 1);
    assert.equal(response.body.locked, false);
  }
});

test('cancellation and timeout interrupt credential resolution, network and a pending body read', async () => {
  const aborted = AbortSignal.abort(Error(key));
  let requests = 0;
  await expectCode(request('image', { signal: aborted, resolveCredential() { requests++; return key; } }), 'CANCELLED');
  const owner = new AbortController();
  let release;
  const delayed = request('image', { signal: owner.signal, resolveCredential: () => new Promise(resolve => { release = resolve; }),
    fetcher: async () => { requests++; } });
  owner.abort();
  await expectCode(delayed, 'CANCELLED');
  release(key);
  await Promise.resolve();
  assert.equal(requests, 0);
  const timer = new AbortController();
  await expectCode(request('video', { signal: timer.signal, fetcher: async () => {
    timer.abort(new DOMException('timeout ' + key, 'TimeoutError'));
    return new Promise(() => {});
  } }), 'TIMEOUT');
  const stream = new AbortController();
  let cancelled = 0;
  const response = new Response(new ReadableStream({ cancel() { cancelled++; } }));
  const reading = request('audio', { signal: stream.signal, fetcher: async () => response });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(response.body.locked, true);
  stream.abort();
  await expectCode(reading, 'CANCELLED');
  assert.equal(cancelled, 1);
  assert.equal(response.body.locked, false);
});
