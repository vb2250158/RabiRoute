import { lookup } from 'node:dns';
import { get } from 'node:https';
import { isIP, BlockList } from 'node:net';
import { open, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import catalog from './catalog.json' with {type:'json'};
const workflowIds = new Set(catalog.map(row => row.id));
const api = 'https://autodl.art/api/v1/comfyui/comfyui_workflow';
export const AUTODL_WORKFLOW_ID = 'minimax_h3_lightx2v_no_pic';
const outputLimit = 512 * 1024 * 1024;
const taskIdValid = id => typeof id === 'string' && /^[\w-]{1,256}$/.test(id);
const timed = (signal, ms) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

async function request(path, { token, signal, fetchImpl = fetch }, body) {
  if (!token || typeof token !== 'string' || /[\r\n]/.test(token)) throw new Error('AutoDL API token is required');
  const headers = { Authorization: token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetchImpl(`${api}/${path}`, { method: body ? 'POST' : 'GET', headers,
    body: body && JSON.stringify(body), signal: timed(signal, 30000), redirect: 'error' });
  if (!response.ok) throw new Error(`AutoDL API HTTP ${response.status}`);
  const payload = await response.json().catch(() => null);
  if (payload?.code !== 'Success' || !payload.data) throw new Error('Invalid or unsuccessful AutoDL API receipt');
  return payload.data;
}

export async function submitAutodlWorkflow({ workflowId = AUTODL_WORKFLOW_ID, inputs, prompt, duration, resolution, ...options }) {
  if (!workflowIds.has(workflowId)) throw new Error('Invalid AutoDL workflow ID');
  const body = inputs ?? (workflowId === AUTODL_WORKFLOW_ID ? { prompt, duration, resolution } : null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid AutoDL workflow inputs');
  const data = await request(workflowId, options, body);
  if (!taskIdValid(data.task_id)) throw new Error('AutoDL submission has no valid task ID; do not resubmit automatically');
  return data.task_id;
}

export async function queryAutodlWorkflow({ taskId, ...options }) {
  if (!taskIdValid(taskId)) throw new Error('Invalid AutoDL task ID');
  const data = await request(`result/${taskId}`, options);
  const status = data.status === 'completed' ? 'SUCCESS' : data.status;
  if (data.task_id !== taskId || !['QUEUED', 'RUNNING', 'FAILED', 'SUCCESS'].includes(status)) throw new Error('Invalid AutoDL task receipt');
  if (status !== 'SUCCESS') return { status };
  // The workflow detail example supplies { url, type, file_type, output_type }.
  const outputs = [];
  for (const item of Array.isArray(data.results) ? data.results : []) {
    const url = safeUrl(typeof item === 'string' ? item : item?.url);
    if (!url) continue;
    const ext = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1];
    const fileType = String(item?.file_type || ext || '').toLowerCase();
    outputs.push({ url: url.href, type: typeof item?.type === 'string' ? item.type : formats[fileType]?.type ?? '', fileType });
  }
  if (!outputs.length) throw new Error('AutoDL success receipt has no usable HTTPS output URL');
  return { status, outputUrl: outputs[0].url, outputs };
}

const blocked = new BlockList();
for (const [network, prefix] of [['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3]]) blocked.addSubnet(network, prefix);

function safeUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !host.includes('.') || host.endsWith('.') || host.endsWith('.localhost') || host.startsWith('[') || (isIP(host) && blocked.check(host))) return null;
  return url;
}

// Resolve and filter inside the connection's lookup, not as a separate preflight.
function publicDownload(url, { signal }) {
  return new Promise((resolve, reject) => {
    const req = get(url, { signal, agent: false, family: 4, lookup(host, options, cb) {
      lookup(host, { family: 4, all: true }, (err, records) => {
        const publicRecord = records?.find(({ address }) => !blocked.check(address));
        if (err || !publicRecord) return cb(new Error('No public download address'));
        if (options.all) cb(null, [publicRecord]); else cb(null, publicRecord.address, 4);
      });
    } }, res => resolve({ status: res.statusCode, body: res }));
    req.on('error', reject);
  });
}

const tag = (bytes, offset, value) => bytes.toString('latin1', offset, offset + value.length) === value;
const formats = Object.assign(Object.create(null), {
  mp4: {type:'video', check:b => tag(b,4,'ftyp')},
  wav: {type:'audio', check:b => tag(b,0,'RIFF') && tag(b,8,'WAVE')},
  png: {type:'image', check:b => b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))},
  jpg: {type:'image', check:b => b[0] === 255 && b[1] === 216 && b[2] === 255},
  webp: {type:'image', check:b => tag(b,0,'RIFF') && tag(b,8,'WEBP')},
  mp3: {type:'audio', check:b => tag(b,0,'ID3') || (b[0] === 255 && (b[1] & 224) === 224)},
  flac: {type:'audio', check:b => tag(b,0,'fLaC')},
});
formats.jpeg = formats.jpg;

// Inspect bounded box headers by offset, never buffer the media payload.
async function verifyMp4(destination, length, signal) {
  const file = await open(destination, 'r');
  const header = Buffer.alloc(16);
  let boxes = 0, video = false, media = false;
  const invalid = () => { throw new Error('Invalid AutoDL mp4 container'); };
  async function read(position, count) {
    signal.throwIfAborted();
    if ((await file.read(header, 0, count, position)).bytesRead !== count) invalid();
  }
  async function walk(start, end, level) {
    const nested = ['moov', 'trak', 'mdia'];
    for (let pos = start; pos < end;) {
      if (++boxes > 16384 || end-pos < 8) invalid();
      await read(pos,8);
      let size = header.readUInt32BE(0), head = 8;
      const type = header.toString('latin1',4,8);
      if (size === 1) { await read(pos+8,8); size = Number(header.readBigUInt64BE()); head = 16; }
      else if (size === 0) size = end-pos;
      if (size < head || size > end-pos) invalid();
      if (!level && !pos && (type !== 'ftyp' || size-head < 8)) invalid();
      if (!level && type === 'mdat' && size > head) media = true;
      if (type === nested[level]) await walk(pos+head,pos+size,level+1);
      if (level === 3 && type === 'hdlr' && size-head >= 24) {
        await read(pos+head+8,4); if (tag(header,0,'vide')) video = true;
      }
      pos += size;
    }
  }
  try { await walk(0,length,0); if (!video || !media) invalid(); } finally { await file.close(); }
}

export async function downloadAutodlOutput({ outputUrl, destination, fileType = 'mp4', maxBytes = outputLimit, signal, fetchImpl = publicDownload }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > outputLimit) throw new Error('Invalid AutoDL download size limit');
  const format = formats[fileType];
  if (!format) throw new Error('Unsupported AutoDL output format');
  const url = safeUrl(outputUrl);
  if (!url) throw new Error('Unsafe AutoDL output URL');
  const deadline = timed(signal, 300000);
  const file = await open(destination, 'wx', 0o600);
  let completed = false;
  try {
    const res = await fetchImpl(url.href, { method: 'GET', redirect: 'error', credentials: 'omit', signal: deadline });
    if (res.status !== 200 || !res.body) {
      res.body?.destroy?.();
      await res.body?.cancel?.();
      throw new Error('AutoDL output download failed');
    }
    let size = 0;
    let prefix = Buffer.alloc(0);
    await pipeline(res.body, async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('AutoDL output exceeds size limit');
        if (prefix.length < 12) prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)]);
        if (prefix.length >= 12 && !format.check(prefix)) throw new Error(`Invalid AutoDL ${fileType} output`);
        yield chunk;
      }
      if (prefix.length < 12) throw new Error('Incomplete AutoDL MP4');
    }, file.createWriteStream(), { signal: deadline });
    if (fileType === 'mp4') await verifyMp4(destination,size,deadline);
    completed = true;
    return destination;
  } finally {
    await file.close();
    if (!completed) await rm(destination, { force: true });
  }
}
