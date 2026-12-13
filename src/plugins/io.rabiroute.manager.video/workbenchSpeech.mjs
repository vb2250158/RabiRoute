import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";

const RATE = 48000;
const MAX_SEGMENTS = 256;
const MAX_TEXT = 10000;
const MAX_TRACK_SECONDS = 600;
const CACHE_TTL = 24 * 60 * 60 * 1000;
const CACHE_BYTES = 256 * 1024 ** 2;
const CACHE_ENTRIES = 256;
const CACHE_NAME = /^speech-v1-[0-9a-f]{64}\.pcm(?:\.[0-9a-f-]{36}\.tmp)?$/;
const DIGEST_BYTES = 32;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const pauseFrames = ms => ms * (RATE / 1000);

function checkText(text, field) {
  if (typeof text !== "string" || !text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
    throw new Error(`${field} 必须是非空的朗读文字。`);
  }
  // A decorated or nested script is not a fallback narration. Never send its wrapper to TTS.
  let array = false;
  if (text.trimStart().startsWith("[")) {
    try { array = Array.isArray(JSON.parse(text)); } catch { /* A plain [heading] is allowed. */ }
  }
  if (array || /```|~~~|[{}]|["']segments["']\s*:/.test(text)) {
    throw new Error(`${field} 不能包含 JSON、代码块或附带说明的分段脚本。`);
  }
}

function parseScript(text) {
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error("分段脚本须为完整的 JSON 对象，不能附带说明。"); }
  if (Object.keys(data).length !== 1 || !Array.isArray(data.segments) || data.segments.length > MAX_SEGMENTS) {
    throw new Error(`JSON 仅接受 segments 数组，须有 1–${MAX_SEGMENTS} 段。`);
  }
  if (!data.segments.length) throw new Error('没有可朗读的段落（segments 为空）。请检查上游稿件或分段脚本后再运行。');
  const ids = new Set();
  let length = 0, fields = 1;
  const segments = data.segments.map((item, i) => {
    const field = `segments[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => !["id", "text", "pauseAfterMs"].includes(key))) {
      throw new Error(`${field} 仅接受 id、text 和可选的 pauseAfterMs。`);
    }
    const { id, text, pauseAfterMs = 0 } = item;
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) || ids.has(id)) {
      throw new Error(`${field}.id 必须唯一，限 1–64 位英文字母、数字、连字符或下划线，以字母或数字开头。`);
    }
    ids.add(id);
    checkText(text, `${field}.text`);
    length += text.length;
    if (length > MAX_TEXT) throw new Error(`合成文字最多 ${MAX_TEXT} 字符。`);
    if (!Number.isInteger(pauseAfterMs) || pauseAfterMs < 0 || pauseAfterMs > 2000) {
      throw new Error(`${field}.pauseAfterMs 必须为 0–2000 的整数。`);
    }
    const input = text.replace(/<\[(嗯|啊|哦|唉)\]>/g, "$1");
    if (/<#|<\[/.test(input)) throw new Error(`${field}.text 请仅填台词，停顿用 pauseAfterMs 指定。`);
    fields += Object.keys(item).length;
    return { id, input, after: i + 1 === data.segments.length ? 0 : pauseFrames(pauseAfterMs) };
  });
  // JSON.parse silently discards duplicate keys. With this flat, verified schema every
  // colon outside a JSON string must correspond to exactly one retained property.
  const separators = text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
  if (separators !== fields) throw new Error("分段 JSON 的字段不能重复。");
  return segments;
}

// Mirror the Web audio card: join cues unless pauses require separate utterances.
function parsePrompt(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("合成文字不能为空。");
  if (prompt.length > 128 * 1024) throw new Error("分段 JSON 超出 128K 字符上限。");
  const trimmed = prompt.trim();
  if (trimmed.startsWith("{")) return { segments: parseScript(trimmed), leading: 0, seconds: MAX_TRACK_SECONDS };
  if (prompt.length > MAX_TEXT) throw new Error(`合成文字最多 ${MAX_TEXT} 字符。`);
  checkText(prompt, "合成文字");
  const segments = [];
  let leading = 0, pauses = 0, offset = 0;
  function add(input) {
    if (!input.trim()) return;
    if (segments.length >= MAX_SEGMENTS) throw new Error(`合成文字最多 ${MAX_SEGMENTS} 段。`);
    segments.push({ id: `segment-${segments.length + 1}`, input, after: 0 });
  }
  if (!/<#(0\.5|1|2)#>/.test(prompt)) add(prompt.replace(/<\[(嗯|啊|哦|唉)\]>/g, "$1"));
  else {
    for (const match of prompt.matchAll(/<#(0\.5|1|2)#>|<\[(嗯|啊|哦|唉)\]>/g)) {
      add(prompt.slice(offset, match.index));
      if (match[2]) add(match[2]);
      else {
        if (++pauses > 50) throw new Error("每次最多添加 50 个停顿。");
        const frames = Number(match[1]) * RATE;
        if (segments.length) segments.at(-1).after += frames;
        else leading += frames;
      }
      offset = match.index + match[0].length;
    }
    add(prompt.slice(offset));
  }
  return { segments, leading, seconds: 300 };
}

function readPcm(wav) {
  if (!Buffer.isBuffer(wav) || wav.length < 44 || wav.length > RATE * MAX_TRACK_SECONDS * 4 + 1024 ** 2 ||
      wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE" || wav.readUInt32LE(4) !== wav.length - 8) {
    throw new Error("没有收到完整的 RIFF/WAVE 音频，或 WAV 文件过大。");
  }
  let channels, rate, data;
  for (let at = 12; at < wav.length;) {
    if (at + 8 > wav.length) throw new Error("WAV 分块头不完整。");
    const name = wav.toString("latin1", at, at + 4), size = wav.readUInt32LE(at + 4);
    const start = at + 8, end = start + size;
    at = end + (size & 1);
    if (at > wav.length) throw new Error("WAV 分块长度超出文件范围。");
    if (name === "fmt ") {
      if (channels || size < 16 || (size !== 16 && (size < 18 || wav.readUInt16LE(start + 16) !== size - 18))) {
        throw new Error("WAV fmt 分块重复或损坏。");
      }
      const format = wav.readUInt16LE(start);
      const extensiblePcm = format === 65534 && size >= 40 && wav.readUInt16LE(start + 18) === 16 &&
        wav.toString("hex", start + 24, start + 40) === "0100000000001000800000aa00389b71";
      channels = wav.readUInt16LE(start + 2);
      rate = wav.readUInt32LE(start + 4);
      if ((format !== 1 && !extensiblePcm) || channels < 1 || channels > 2 || rate < 8000 || rate > RATE ||
          wav.readUInt16LE(start + 14) !== 16 || wav.readUInt16LE(start + 12) !== channels * 2 ||
          wav.readUInt32LE(start + 8) !== rate * channels * 2) {
        throw new Error("需要完整的 8–48 kHz 单声道或双声道 PCM16 LE WAV。");
      }
    } else if (name === "data") {
      if (!channels || data || !size || size % (channels * 2)) throw new Error("WAV data 分块缺少格式、重复、为空或含残帧。");
      data = wav.subarray(start, end);
    }
  }
  if (!data) throw new Error("WAV 缺少音频数据。");
  return { data, channels, rate };
}

function checkDuration(frames, seconds) {
  if (frames > seconds * RATE) throw new Error(`合成音频含停顿须在 ${seconds / 60} 分钟以内。`);
}

async function normalize(wav, reserved, seconds, signal) {
  const { data, rate, channels } = readPcm(wav);
  const frames = data.length / (2 * channels);
  const length = Math.round(frames * RATE / rate);
  checkDuration(reserved + length, seconds);
  if (channels === 1 && rate === RATE) return Buffer.from(data);
  const mono = index => {
    const offset = index * channels * 2;
    const left = data.readInt16LE(offset);
    return channels === 1 ? left : (left + data.readInt16LE(offset + 2)) / 2;
  };
  const pcm = Buffer.allocUnsafe(length * 2);
  // Linear interpolation in source-frame coordinates. Yield between batches on long clips.
  for (let i = 0; i < length; i++) {
    if (i && i % 262144 === 0) await setImmediate(undefined, { signal });
    const position = i * rate / RATE, index = Math.floor(position);
    const current = mono(index), next = mono(Math.min(index + 1, frames - 1));
    pcm.writeInt16LE(Math.round(current + (next - current) * (position - index)), i * 2);
  }
  return pcm;
}

function encodeTrack(parts, frames) {
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (const { pcm, offset } of parts) pcm.copy(wav, 44 + offset * 2);
  return wav;
}

// Optional, reconstructible local cache only. Scope is supplied by the owner, not by the script.
async function openCache(dir, scope) {
  if (typeof dir !== "string" || !scope || !path.isAbsolute(dir) || /^[/\\]{2}/.test(dir) || dir.split(/[/\\]/).includes("..")) return;
  const root = path.resolve(dir);
  const volume = path.parse(root).root;
  if (root === volume) return;
  try {
    // Check the deepest existing parent before creating any missing subdirectories.
    let parent = root;
    while (parent !== volume && !await fs.lstat(parent).catch(error => { if (error.code !== "ENOENT") throw error; })) {
      parent = path.dirname(parent);
    }
    if (path.relative(parent, await fs.realpath(parent))) return;
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(root);
    if (!stat.isDirectory() || path.relative(root, await fs.realpath(root))) return;
    return { root, stat, scopeKey: sha256(JSON.stringify(scope)) };
  } catch { return undefined; } // A cache outage must not invalidate an otherwise usable track.
}

async function currentCache({ root, stat }) {
  const current = await fs.lstat(root);
  return current.isDirectory() && current.dev === stat.dev && current.ino === stat.ino;
}

const digest = (key, pcm) => createHash("sha256").update(key).update(pcm).digest();
const expired = stat => stat.mtimeMs < Date.now() - CACHE_TTL || stat.mtimeMs > Date.now() + 1000;

async function readCached(cache, file, key, signal) {
  try {
    if (!await currentCache(cache)) return;
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || expired(stat) || stat.size <= DIGEST_BYTES || stat.size % 2 ||
        stat.size > DIGEST_BYTES + RATE * MAX_TRACK_SECONDS * 2) return;
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const current = await handle.stat();
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) return;
      const bytes = await handle.readFile({ signal });
      const pcm = bytes.subarray(DIGEST_BYTES);
      if (bytes.length === stat.size && digest(key, pcm).equals(bytes.subarray(0, DIGEST_BYTES))) return pcm;
    } finally { await handle.close(); }
  } catch { signal?.throwIfAborted(); }
}

async function writeCached(cache, file, key, pcm, signal) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let staged = false;
  try {
    if (!await currentCache(cache)) return;
    signal?.throwIfAborted();
    const handle = await fs.open(temporary, "wx", 0o600);
    staged = true;
    try {
      await handle.writeFile(digest(key, pcm), { signal });
      await handle.writeFile(pcm, { signal });
    } finally { await handle.close(); }
    if (!await currentCache(cache)) return;
    signal?.throwIfAborted();
    await fs.rename(temporary, file);
    staged = false;
  } catch { signal?.throwIfAborted(); }
  finally {
    if (staged && await currentCache(cache).catch(() => false)) await fs.unlink(temporary).catch(() => {});
  }
}

// Write time is authoritative: reads don't extend the 24 h window. Only our regular files
// are evictable. A crash before rename leaves an ignored temporary file, swept on expiry.
async function pruneCache(cache) {
  if (!await currentCache(cache)) return;
  const files = [];
  for (const name of await fs.readdir(cache.root)) {
    if (!CACHE_NAME.test(name)) continue;
    const file = path.join(cache.root, name);
    const stat = await fs.lstat(file).catch(() => null);
    if (!stat?.isFile() || stat.nlink !== 1 || (name.endsWith(".tmp") && !expired(stat))) continue;
    files.push({ file, stat });
  }
  let bytes = 0, count = 0;
  for (const { file, stat } of files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)) {
    if (!expired(stat) && count < CACHE_ENTRIES && bytes + stat.size <= CACHE_BYTES) {
      count++;
      bytes += stat.size;
      continue;
    }
    // Another writer may have refreshed this key since the scan.
    const fresh = await fs.lstat(file).catch(() => null);
    if (fresh?.ino === stat.ino && fresh.mtimeMs === stat.mtimeMs && await currentCache(cache)) {
      await fs.unlink(file).catch(() => {});
    }
  }
}

/**
 * Compose a complete PCM16 WAV and sample-aligned timings. Only the injected synthesize
 * may contact a provider. Each segment owns its following pause; speech bounds exclude
 * inserted silence, not any silence already in the provider response. A rejected track
 * yields no artifact, but verified individual segments remain reusable on retry.
 */
export async function synthesizeTrack({ prompt, model, voice, speed, signal, synthesize, cacheDir, cacheScope, onSegment }) {
  signal?.throwIfAborted();
  const plan = parsePrompt(prompt);
  const cache = await openCache(cacheDir, cacheScope);
  const segments = [], parts = [];
  let frames = plan.leading, cacheHits = 0, completed = 0;
  onSegment?.({ current: 0, total: plan.segments.length, unit: '段', label: '配音' });
  try {
    for (const { id, input, after } of plan.segments) {
      signal?.throwIfAborted();
      const request = { model, voice, speed, input };
      const key = cache && sha256(JSON.stringify([cache.scopeKey, request]));
      const file = cache && path.join(cache.root, `speech-v1-${key}.pcm`);
      let pcm = cache && await readCached(cache, file, key, signal);
      signal?.throwIfAborted();
      if (pcm) {
        checkDuration(frames + pcm.length / 2 + after, plan.seconds);
        cacheHits++;
      } else {
        const wav = await synthesize(request, signal);
        signal?.throwIfAborted();
        pcm = await normalize(wav, frames + after, plan.seconds, signal);
        signal?.throwIfAborted();
        if (cache) await writeCached(cache, file, key, pcm, signal);
      }
      const start = segments.length ? frames : 0;
      const speechEnd = frames + pcm.length / 2;
      parts.push({ pcm, offset: frames });
      segments.push({ id, start: start / RATE, end: (speechEnd + after) / RATE, speechStart: frames / RATE, speechEnd: speechEnd / RATE });
      frames = speechEnd + after;
      onSegment?.({ current: ++completed, total: plan.segments.length, unit: '段', label: '配音' });
    }
  } finally {
    if (cache) await pruneCache(cache).catch(() => {});
  }
  signal?.throwIfAborted();
  const wav = encodeTrack(parts, frames);
  const timing = { schemaVersion: 1, sampleRate: RATE, durationSeconds: frames / RATE, audioSha256: sha256(wav), segments };
  return { wav, timing, cacheHits };
}
