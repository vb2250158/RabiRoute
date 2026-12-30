import { ARK_CHAT_ENDPOINT } from './ark-chat.mjs';

// Protocol allowlist, NOT an account grant. The caller selects a model from
// the authorised connection and verifies task ownership before reading it.
const root = 'https://ark.cn-beijing.volces.com/api/v3/';
const operations = {
  image: ['images/generations', /^doubao-seedream-(?:4-0-\d{8}|5-(?:5|0-(?:flash|pro))-\d{6})$/],
  video: ['contents/generations/tasks', /^doubao-seedance-(?:1-0-pro-fast|2-0(?:-fast|-mini)?|2-[56](?:-flash)?)-\d{6}$/],
  '3d': ['contents/generations/tasks', /^(?:doubao-seed3d-2-0|hitem3d-2-0|hyper3d-gen2)-\d{6}$/],
  audio: ['contents/generations', /^doubao-seed-audio-1-5-\d{6}$/],
  embedding: ['embeddings', /^doubao-embedding-(?:(?:large-)?text-\d{6}|vision-250328)$/],
  'multimodal-embedding': ['embeddings/multimodal', /^doubao-embedding-vision-\d{6}$/],
  translation: ['responses', /^doubao-seed-translation-250915$/],
};
export function supportsArkSpecialized(operation, model) {
  return typeof operation === 'string' && Object.hasOwn(operations, operation) &&
    typeof model === 'string' && operations[operation][1].test(model);
}
export function isDedicatedArkModel(model) {
  return Object.keys(operations).some(operation => supportsArkSpecialized(operation, model));
}

const MiB = 1024 * 1024;
const requestLimit = 32 * MiB;
const taskPattern = /^cgt-[A-Za-z0-9][A-Za-z0-9_-]{0,123}$/;
class ArkError extends Error {}
const fault = code => new ArkError('MODEL_SERVICE_ARK_' + code);
const check = condition => { if (!condition) throw fault('INPUT_INVALID'); };
const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

// Accept plain JSON data only. Check every object, including nested media
// descriptors, before serialising the request or looking up a credential.
function fields(value, allowed) {
  check(record(value));
  for (const key of Reflect.ownKeys(value)) {
    const entry = Object.getOwnPropertyDescriptor(value, key);
    check(allowed.includes(key) && entry.enumerable && entry.value !== undefined);
  }
}
function list(items, max) {
  check(Array.isArray(items) && items.length >= 1 && items.length <= max &&
    Object.getPrototypeOf(items) === Array.prototype && Reflect.ownKeys(items).length === items.length + 1);
  for (let i = 0; i < items.length; i++) check(Object.getOwnPropertyDescriptor(items, i)?.value !== undefined);
}
function text(value, max) {
  check(typeof value === 'string' && value.length <= max && value.trim() && !value.includes('\0'));
}
function choice(value, options) {
  if (value !== undefined) check(options.includes(value));
}
function integer(value, min, max) {
  if (value !== undefined) check(Number.isSafeInteger(value) && value >= min && value <= max);
}
function language(value) {
  check(typeof value === 'string' && /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(value));
}

const mediaTypes = {
  image_url: /^data:image\/(?:jpg|jpeg|png|webp);base64,/,
  video_url: /^data:video\/(?:mp4|mov|quicktime|avi);base64,/,
  audio_url: /^data:audio\/(?:wav|mp3|mpeg);base64,/,
};
function inlineMedia(type, value, budget) {
  check(typeof value === 'string' && value.length <= budget.left);
  budget.left -= value.length;
  const prefix = value.match(mediaTypes[type]);
  check(prefix);
  const data = value.slice(prefix[0].length);
  check(data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data));
}

function image(model, params, budget) {
  fields(params, ['prompt', 'image', 'size', 'output_format', 'response_format', 'watermark', 'background']);
  text(params.prompt, 16000);
  const legacy = model.startsWith('doubao-seedream-4-');
  const latest = model.startsWith('doubao-seedream-5-5-');
  choice(params.watermark, [true, false]);
  choice(params.response_format, ['url', 'b64_json']);
  choice(params.output_format, legacy ? [] : ['png', 'jpeg']);
  choice(params.background, legacy ? [] : latest ? ['auto', 'transparent', 'opaque'] : ['transparent', 'opaque']);
  check(params.background !== 'transparent' || params.output_format !== 'jpeg');
  if (!latest && params.background === 'transparent') check(params.image !== undefined && params.output_format === 'png');
  if (params.image !== undefined) {
    const images = Array.isArray(params.image) ? params.image : [params.image];
    list(images, legacy ? 14 : !latest && params.background === 'transparent' ? 1 : 10);
    for (const item of images) inlineMedia('image_url', item, budget);
  }
  if (params.size !== undefined) {
    text(params.size, 12);
    if (/^\d{3,5}x\d{3,5}$/.test(params.size)) {
      const [w, h] = params.size.split('x').map(Number);
      const max = legacy ? 16777216 : latest ? 8294400 : 4624220;
      check(w * h >= 921600 && w * h <= max && w / h >= 1 / 16 && w / h <= 16);
    } else choice(params.size, legacy ? ['1K', '2K', '4K'] : ['1K', '1.5K', '2K']);
  }
}

function content(operation, parts, budget) {
  list(parts, 16);
  const groups = { text: [], image_url: [], video_url: [], audio_url: [] };
  for (const part of parts) {
    fields(part, ['type', 'text', 'role', 'image_url', 'audio_url', 'video_url']);
    const { type } = part;
    check(typeof type === 'string' && Object.hasOwn(groups, type));
    groups[type].push(part);
    if (type === 'text') {
      fields(part, ['type', 'text']);
      text(part.text, operation === 'multimodal-embedding' ? 100000 : 16000);
      continue;
    }
    const multimodal = operation === 'multimodal-embedding';
    fields(part, operation === '3d' || multimodal ? ['type', type] : ['type', type, 'role']);
    const media = part[type];
    fields(media, multimodal && type === 'video_url' ? ['url', 'fps'] : ['url']);
    if (media.fps !== undefined) check(Number.isFinite(media.fps) && media.fps >= 0.2 && media.fps <= 5);
    inlineMedia(type, media.url, budget);
    if (type === 'image_url') choice(part.role, ['first_frame', 'last_frame', 'reference_image']);
    if (type === 'video_url') choice(part.role, ['reference_video', 'dubbing_video']);
    if (type === 'audio_url') choice(part.role, ['reference_audio', 'separate_audio']);
  }
  return groups;
}

function video(model, params, budget) {
  const legacy = model.startsWith('doubao-seedance-1-');
  const long = /^doubao-seedance-2-[56]-/.test(model);
  fields(params, ['content', 'duration', 'ratio', 'resolution', 'watermark', 'return_last_frame',
    ...(legacy ? ['camera_fixed', 'seed'] : ['generate_audio'])]);
  const { text, image_url: images, video_url: videos, audio_url: audios } = content('video', params.content, budget);
  check(text.length <= 1 && (text.length || images.length || videos.length));
  // Use the structured controls only, not Ark's less strictly checked CLI-style suffixes.
  check(!/(?:^|\s)--[a-z]/i.test(text[0]?.text ?? ''));
  check(images.length <= (legacy ? 1 : 9) && videos.length <= (legacy ? 0 : 3) && audios.length <= (legacy ? 0 : 3));
  check(videos.every(item => item.role === 'reference_video') && audios.every(item => item.role === 'reference_audio'));
  check(!audios.length || images.length || videos.length);
  const reference = images.filter(item => item.role === 'reference_image').length;
  if (reference || videos.length || audios.length) check(!legacy && reference === images.length);
  else if (images.length > 1) check(!legacy && images.length === 2 &&
    images.some(item => item.role === 'first_frame') && images.some(item => item.role === 'last_frame'));
  else check(images[0]?.role !== 'last_frame');
  if (long && images.length && !reference) choice(params.ratio, ['adaptive']);
  if (params.duration !== -1 || legacy) integer(params.duration, legacy ? 2 : 4, long ? 30 : legacy ? 12 : 15);
  choice(params.ratio, ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive']);
  choice(params.resolution, ['480p', '720p', '1080p', '4k']);
  if (params.resolution === '4k') check(!legacy && !/(?:flash|fast|mini)-/.test(model));
  if (params.resolution === '1080p') check(!/(?:2-5-flash|2-0-(?:fast|mini))-/.test(model));
  if (params.resolution === '480p') check(!/^doubao-seedance-2-6-\d/.test(model));
  for (const field of ['watermark', 'generate_audio', 'camera_fixed', 'return_last_frame']) choice(params[field], [true, false]);
  integer(params.seed, -1, 2147483647);
}

function threeD(model, params, budget) {
  const hyper = model.startsWith('hyper3d-'), hitem = model.startsWith('hitem3d-');
  fields(params, hyper || hitem ? ['content'] : ['content', 'file_format', 'subdivision_level']);
  choice(params.file_format, ['glb', 'obj', 'usd', 'usdz']);
  choice(params.subdivision_level, ['high', 'medium', 'low']);
  const { text, image_url: images, video_url: videos, audio_url: audios } = content('3d', params.content, budget);
  check(!videos.length && !audios.length && text.length <= 1 && images.length <= (hyper ? 5 : hitem ? 4 : 1));
  if (hyper) check(images.every(item => /^data:image\/(?:jpg|jpeg|png);/.test(item.image_url.url)));
  if (hitem) check(images.every(item => item.image_url.url.length <= Math.ceil(10 * MiB / 3) * 4 + 24));
  const [prompt, ...flags] = (text[0]?.text.trim() ?? '').split(/(?:^|\s+)--/);
  check(images.length || (hyper && prompt.trim()));
  check(hyper ? prompt.length <= 400 && /^[\x20-\x7e]*$/.test(prompt) : !prompt);
  for (const flag of flags) {
    if (hitem) check(/^(?:(?:ff|fileformat) [1-5]|resolution 1536(?:pro)?)$/.test(flag));
    else if (hyper) check(/^(?:(?:sl|subdivisionlevel) (?:low|medium|high)|(?:ff|fileformat) (?:glb|obj|fbx|usdz|stl))$/.test(flag));
    else check(/^(?:subdivisionlevel (?:low|medium|high)|fileformat (?:glb|obj|usd|usdz))$/.test(flag));
  }
}

const audioFields = ['sample_rate', 'speech_rate', 'loudness_rate', 'pitch_rate'];
function audio(params, budget) {
  fields(params, ['content', 'output_format', 'audio_config', 'dubbing_config', 'include', 'watermark']);
  const { text, image_url: images, video_url: videos, audio_url: audios } = content('audio', params.content, budget);
  const separate = audios.some(item => item.role === 'separate_audio');
  const dub = videos.some(item => item.role === 'dubbing_video');
  check(images.length <= 1 && videos.length <= 1 && audios.length <= 6 && text.length === (dub ? 0 : 1));
  check(!images.length || (!videos.length && !audios.length && images[0].role === 'reference_image'));
  check(videos.every(item => item.role) && audios.every(item => item.role));
  if (separate) check(!videos.length && audios.length === 1);
  if (dub) {
    check(!audios.length);
    fields(params.dubbing_config, ['target_language']);
    language(params.dubbing_config.target_language);
  } else check(params.dubbing_config === undefined);
  choice(params.output_format, ['mp3', 'wav', 'pcm', 'ogg_opus']);
  choice(params.watermark, [true, false]);
  if (params.audio_config !== undefined) {
    const config = params.audio_config;
    fields(config, separate || dub ? ['sample_rate'] : audioFields);
    choice(config.sample_rate, params.output_format === 'ogg_opus' ? [48000] : [8000, 16000, 24000, 32000, 44100, 48000]);
    integer(config.speech_rate, -50, 100);
    integer(config.loudness_rate, -50, 100);
    integer(config.pitch_rate, -12, 12);
  }
  if (params.include !== undefined) {
    list(params.include, 5);
    check(!separate);
    for (const item of params.include) choice(item, ['subtitles.srt', 'subtitles.jsonl',
      ...(videos.length ? ['video_url'] : []), ...(dub ? ['subtitles_source.srt', 'subtitles_source.jsonl'] : [])]);
  }
}

function requestBody(operation, model, params) {
  const budget = { left: requestLimit };
  switch (operation) {
    case 'image': image(model, params, budget); break;
    case 'video': video(model, params, budget); break;
    case '3d': threeD(model, params, budget); break;
    case 'audio': audio(params, budget); break;
    case 'embedding': {
      fields(params, ['input', 'encoding_format']);
      const inputs = Array.isArray(params.input) ? params.input : [params.input];
      list(inputs, 256);
      for (const input of inputs) {
        text(input, 100000);
        check(Buffer.byteLength(input) <= 100000);
      }
      choice(params.encoding_format, ['float', 'base64']);
      break;
    }
    case 'multimodal-embedding': {
      const version = Number(model.slice(-6));
      fields(params, ['input', 'encoding_format', 'instructions', ...(version >= 250615 ? ['dimensions'] : [])]);
      const parts = content(operation, params.input, budget);
      check(!parts.audio_url.length);
      choice(params.encoding_format, ['float', 'base64']);
      choice(params.dimensions, [1024, 2048]);
      if (params.instructions !== undefined) text(params.instructions, 4096);
      break;
    }
    case 'translation': {
      fields(params, ['text', 'translation_options']);
      text(params.text, 4096);
      const options = params.translation_options;
      fields(options, ['target_language', 'source_language']);
      language(options.target_language);
      if (options.source_language !== undefined) language(options.source_language);
      return { model, store: false, stream: false, input: [{ role: 'user', content: [
        { type: 'input_text', text: params.text, translation_options: options },
      ] }] };
    }
  }
  return { ...params, model };
}

function valid(condition) {
  if (!condition) throw fault('RESPONSE_INVALID');
}
function select(source, keys) {
  return Object.fromEntries(keys.filter(key => typeof source?.[key] === 'string' ||
    Number.isFinite(source?.[key]) || typeof source?.[key] === 'boolean').map(key => [key, source[key]]));
}
function download(url) {
  valid(typeof url === 'string' && url.length <= 16384 && URL.canParse(url));
  const address = new URL(url);
  valid(address.protocol === 'https:' && !address.username && !address.password);
  return url;
}
function embedding(item) {
  valid(record(item));
  const vector = item.embedding;
  valid(Array.isArray(vector) ? vector.length > 0 && vector.every(Number.isFinite)
    : typeof vector === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(vector));
  return { ...select(item, ['object', 'index']), embedding: vector };
}

// Project only native result fields. Request headers, user/account metadata,
// upstream diagnostics and echoed input must never reach the caller.
function resultBody(operation, model, taskId, value) {
  valid(record(value));
  const task = operation === 'video' || operation === '3d';
  if (taskId && (value.id !== taskId || value.model !== model)) throw fault('TASK_MISMATCH');
  if (value.error && !(taskId && value.status === 'failed')) throw fault('UPSTREAM_ERROR');
  if (value.model !== undefined && value.model !== model) throw fault('MODEL_MISMATCH');
  const result = select(value, ['model', 'object', 'created', 'created_at', 'updated_at']);
  if (record(value.usage)) {
    result.usage = select(value.usage, ['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens',
      'total_tokens', 'generated_images', 'input_images', 'duration_ms', 'final_duration_ms']);
  }
  if (task) {
    valid(typeof value.id === 'string' && taskPattern.test(value.id));
    if (!taskId) return { id: value.id };
    valid(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired'].includes(value.status));
    Object.assign(result, select(value, ['id', 'status', 'duration', 'resolution', 'ratio', 'seed', 'frames', 'framespersecond',
      'generate_audio', 'service_tier', 'execution_expires_after']));
    if (value.status === 'succeeded') {
      const key = operation === 'video' ? 'video_url' : 'file_url';
      result.content = { [key]: download(value.content?.[key]) };
      if (operation === 'video' && value.content.last_frame_url) result.content.last_frame_url = download(value.content.last_frame_url);
    }
  } else if (operation === 'image') {
    valid(Array.isArray(value.data) && value.data.length > 0);
    result.data = value.data.map(item => {
      if (item?.error) throw fault('UPSTREAM_ERROR');
      const row = select(item, ['size', 'output_format', 'background']);
      if (item?.url) return { ...row, url: download(item.url) };
      valid(typeof item?.b64_json === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json));
      return { ...row, b64_json: item.b64_json };
    });
  } else if (operation === 'audio') {
    const content = value.content;
    valid(Array.isArray(content?.audios) && content.audios.length > 0);
    result.content = {};
    for (const key of ['audios', 'subtitles', 'subtitles_source']) {
      if (content[key] == null) continue;
      valid(Array.isArray(content[key]));
      result.content[key] = content[key].map(item => ({
        ...select(item, ['type', 'format', 'description']), url: download(item?.url),
      }));
    }
    if (content.video_url) result.content.video_url = download(content.video_url);
    if (record(value.audio_config)) result.audio_config = select(value.audio_config, audioFields);
    Object.assign(result, select(value, ['id', 'output_format', 'watermark']));
  } else if (operation === 'translation') {
    if (value.status && value.status !== 'completed') throw fault('UPSTREAM_ERROR');
    valid(Array.isArray(value.output));
    Object.assign(result, select(value, ['id', 'status']));
    result.output = value.output.filter(item => item?.type === 'message' && item.role === 'assistant').map(item => {
      valid(Array.isArray(item.content));
      const content = item.content.filter(part => part?.type === 'output_text' && typeof part.text === 'string' && part.text.trim())
        .map(({ type, text }) => ({ type, text }));
      return { ...select(item, ['type', 'id', 'role', 'status']), content };
    });
    valid(result.output.some(item => item.content.length));
  } else if (operation === 'embedding') {
    valid(Array.isArray(value.data) && value.data.length > 0);
    result.data = value.data.map(embedding);
  } else result.data = embedding(value.data);
  return result;
}

async function readJSON(response, limit, signal) {
  const reader = response.body?.getReader();
  valid(reader);
  const chunks = [];
  let bytes = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (Number(response.headers?.get('content-length')) > limit) throw fault('RESPONSE_LIMIT');
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if ((bytes += value.byteLength) > limit) throw fault('RESPONSE_LIMIT');
      chunks.push(value);
    }
    signal.throwIfAborted();
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))); }
    catch { throw fault('RESPONSE_INVALID'); }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/** One request only. A timed-out generation may have been accepted upstream. */
export async function invokeArkSpecialized({ operation, model, parameters = {}, taskId, signal, resolveCredential, fetcher = fetch }) {
  if (!supportsArkSpecialized(operation, model)) throw fault('MODEL_MISMATCH');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(150000)].filter(Boolean));
  const interrupted = () => fault(deadline.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED');
  if (deadline.aborted) throw interrupted();
  const query = taskId !== undefined;
  let url = root + operations[operation][0], body;
  if (query) {
    if (!['video', '3d'].includes(operation) || typeof taskId !== 'string' || !taskPattern.test(taskId)) throw fault('TASK_MISMATCH');
    fields(parameters, []);
    url += '/' + taskId;
  } else {
    body = JSON.stringify(requestBody(operation, model, parameters));
    check(Buffer.byteLength(body) <= requestLimit);
  }
  async function send() {
    let key;
    try { key = await resolveCredential(ARK_CHAT_ENDPOINT); }
    catch { throw fault('CREDENTIAL_REQUIRED'); }
    deadline.throwIfAborted();
    if (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key) || key.startsWith('ck_')) throw fault('CREDENTIAL_REQUIRED');
    const response = await fetcher(url, {
      method: query ? 'GET' : 'POST', redirect: 'error', signal: deadline,
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(!query && { body }),
    });
    if (deadline.aborted || !response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw fault('FORBIDDEN');
      if (response.status === 404 && query) throw fault('TASK_MISMATCH');
      if (response.status === 408 || response.status === 504) throw fault('TIMEOUT');
      if (response.status === 429) throw fault('RATE_LIMITED');
      throw fault('UPSTREAM_ERROR');
    }
    const limit = operation === 'image' || operation.endsWith('embedding') ? 32 * MiB : 2 * MiB;
    const value = await readJSON(response, limit, deadline);
    const result = resultBody(operation, model, taskId, value);
    // Also guard against a broken upstream reflecting a credential in a public field.
    const encoded = JSON.stringify(result);
    valid(!encoded.includes('Bearer ' + key) && !encoded.includes(JSON.stringify(key)) && (key.length < 8 || !encoded.includes(key)));
    return result;
  }
  let onAbort;
  const cancellation = new Promise((_, reject) => {
    onAbort = () => reject(interrupted());
    deadline.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([send(), cancellation]); }
  catch (error) {
    if (deadline.aborted) throw interrupted();
    if (error instanceof ArkError) throw error;
    throw fault('UPSTREAM_ERROR');
  } finally { deadline.removeEventListener('abort', onAbort); }
}
