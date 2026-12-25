import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import * as compression from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { basename } from "node:path";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const modelName = value => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 160) : "";
const moment = value => typeof value === "number" ? value < 1e11 ? value * 1000 : value : Date.parse(value);

export function event(key, timestamp, model, input, cached, output, cacheWrite = 0) {
  const time = moment(timestamp);
  input = count(input);
  output = count(output);
  if (!Number.isFinite(time) || !(input || output)) return null;
  return {
    key: createHash("sha256").update(String(key)).digest("hex").slice(0, 32),
    time, model: modelName(model), input, cached: Math.min(input, count(cached)),
    output, cacheWrite: Math.min(input, count(cacheWrite))
  };
}

function* zstdFrames(bytes) {
  if (typeof compression.zstdDecompressSync !== "function") throw new Error("ZSTD_UNAVAILABLE");
  let start = 0;
  while (start < bytes.length) {
    // The magic bytes can also occur inside a compressed block. Use the decoder's
    // consumed byte count, including when a file contains multiple Zstd frames.
    const { buffer, engine } = compression.zstdDecompressSync(bytes.subarray(start), { info: true });
    if (!engine.bytesWritten) throw new Error("ZSTD_NO_PROGRESS");
    start += engine.bytesWritten;
    yield buffer;
  }
}

async function* matchingLines(stream, matches) {
  const headLimit = 512;
  let pieces = [];
  let length = 0;
  let matched = false;
  let skip = false;
  for await (const bytes of stream) {
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline;
      if (!skip) {
        const piece = bytes.subarray(start, end);
        if (!matched) {
          const prefix = pieces.length
            ? Buffer.concat([...pieces, piece.subarray(0, headLimit - length)])
            : piece.subarray(0, headLimit);
          if (prefix.length >= headLimit || newline >= 0) {
            matched = matches.test(prefix.toString());
            skip = !matched;
          }
        }
        if (!skip) {
          pieces.push(piece);
          length += piece.length;
        }
      }
      if (newline < 0) break;
      if (matched) yield Buffer.concat(pieces, length).toString();
      pieces = [];
      length = 0;
      matched = false;
      skip = false;
      start = end + 1;
    }
  }
  if (!skip && length) {
    const tail = Buffer.concat(pieces, length).toString();
    if (matched || matches.test(tail)) yield tail;
  }
}

export async function* logEvents(file, matches, health, headOnly = false) {
  const stream = /\.(zst|zstd)$/.test(file)
    ? Readable.from(zstdFrames(await readFile(file)))
    : health.handle
      ? health.handle.createReadStream({ highWaterMark: 1024 * 1024, start: health.start, end: health.end, autoClose: false })
      : createReadStream(file, { highWaterMark: 1024 * 1024 });
  if (headOnly) {
    for await (const line of matchingLines(stream, matches)) {
      try { yield JSON.parse(line); }
      catch { health.invalid++; }
    }
    return;
  }
  // readline emits input errors independently of the iterator.
  let failure;
  stream.on("error", error => { failure = error; });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("error", error => { failure = error; });
  try {
    for await (const line of lines) {
      if (!matches.test(line)) continue;
      try {
        yield JSON.parse(line);
      } catch {
        health.invalid++;
      }
    }
    if (failure) throw failure;
  } finally {
    lines.close();
    if (!health.handle) stream.destroy();
  }
}

function codexUsage(keyPrefix, row, usage, model) {
  return event(keyPrefix, row.timestamp, model, usage.input_tokens, usage.cached_input_tokens,
    usage.output_tokens, usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens);
}

export async function readCodex(file, health) {
  const rows = [];
  let { model = "", defaultModel = "", previous, thread = basename(file).replace(/\.(zst|zstd)$/, "") } = health.context ?? {};
  for await (const row of logEvents(file, /"type"\s*:\s*"(session_meta|turn_context|token_count|model_reroute)"/, health, true)) {
    const p = row.payload ?? {};
    if (row.type === "session_meta") {
      thread = p.id ?? thread;
      defaultModel = modelName(p.model);
      continue;
    }
    if (row.type === "turn_context") {
      model = modelName(p.model);
      continue;
    }
    if (p.type === "model_reroute") {
      model = modelName(p.to_model ?? p.toModel) || model;
      continue;
    }
    const info = p.info;
    if (p.type !== "token_count" || !info) continue;
    const total = info.total_token_usage;
    const last = info.last_token_usage;
    if (total && previous?.counters &&
        Object.keys(total).every(name => total[name] === previous.counters[name])) continue;
    if (!total && !last) continue;
    const difference = total && previous?.counters &&
      total.input_tokens >= previous.counters.input_tokens &&
      total.output_tokens >= previous.counters.output_tokens
      ? Object.fromEntries(Object.entries(total).map(([name, value]) => [name, value - (previous.counters[name] ?? 0)]))
      : undefined;
    // A historical file may omit last_token_usage. The cumulative delta is then the best evidence.
    const usage = last ?? difference ?? total;
    const signature = [row.timestamp, total?.total_tokens, total?.input_tokens, usage.input_tokens,
      usage.cached_input_tokens, usage.output_tokens].join(":");
    const key = total ? signature : [thread, signature].join(":");
    const result = codexUsage(key, row, usage, p.model ?? info.model ?? (model || defaultModel));
    if (result) rows.push(result);
    previous = { counters: total };
  }
  health.context = { model, defaultModel, previous, thread };
  return rows;
}

function dshModel(data) {
  const model = data.model;
  return modelName(model?.id ?? model?.name ?? model ?? data.modelId ?? data.selection?.modelId ??
    data.selection?.model?.id ?? data.message?.source?.model ?? data.message?.model);
}

export async function readDsh(file, health) {
  let rows = [];
  let model = "";
  let previous = null;
  for await (const row of logEvents(file, /"type"\s*:\s*"(session\/end-seed|model\/selection|assistant\/message|assistant\/attempt|llm\/retry-started|compaction\/summary)"/, health, true)) {
    const data = row.data ?? {};
    if (row.type === "model/selection") model = dshModel(data) || model;
    if (row.type === "session/end-seed" && data.inherited === true) {
      rows = [];
      previous = null;
    }
    if (row.type === "llm/retry-started" && previous?.turn === data.turn && previous?.step === data.step) previous = null;
    const assistant = row.type === "assistant/message" || row.type === "assistant/attempt";
    if (!assistant && row.type !== "compaction/summary") continue;
    const usage = data.usage ?? data.stream?.findLast?.(item => item.chunk?.usage)?.chunk.usage;
    if (!usage) continue;
    const cached = count(usage.cacheReadTokens);
    const written = count(usage.cacheWriteTokens);
    const input = count(usage.inputTokens) + cached + written;
    const key = [row.time, row.seq, data.turn, data.step, input, cached, usage.outputTokens].join(":");
    const result = event(key, row.time, dshModel(data) || model, input, cached, usage.outputTokens, written);
    if (assistant && previous?.turn === data.turn && previous?.step === data.step) rows.pop();
    if (result) rows.push(result);
    previous = assistant && result ? { turn: data.turn, step: data.step } : null;
  }
  return rows;
}

// Google-format prompt counts already include cache hits. Tool prompts and
// reasoning are separate from prompt and candidate counts respectively.
function generation(key, timestamp, model, input, cached, output, thoughts, tool) {
  return event(key, timestamp, model, count(input) + count(tool), cached, count(output) + count(thoughts));
}

export async function readGemini(file, health) {
  const rows = new Map();
  let session = health.context?.session;
  function consume(row) {
    if (!row || typeof row !== "object") return;
    if (!session && typeof row.sessionId === "string" && row.sessionId) session = row.sessionId;
    if (!session) return;
    // Both the older JSON snapshot and the JSONL checkpoint can replay messages.
    const records = row.$set?.messages ?? row.messages;
    for (const message of Array.isArray(records) ? records : [row]) {
      if (message?.type !== "gemini" || !message.tokens || typeof message.id !== "string" || !message.id) continue;
      const { input, cached, output, thoughts, tool } = message.tokens;
      const item = generation([session, message.id].join(":"), message.timestamp, message.model, input, cached, output, thoughts, tool);
      if (item) rows.set(item.key, item);
    }
  }
  if (file.endsWith(".json")) {
    try { consume(JSON.parse(await readFile(file, "utf8"))); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      health.invalid++;
    }
  } else {
    for await (const row of logEvents(file, /"(?:sessionId|tokens)"\s*:/, health)) consume(row);
    health.context = { session };
  }
  return [...rows.values()];
}

export async function readQwen(file, health) {
  const rows = new Map();
  for await (const row of logEvents(file, /"(?:usageMetadata|input_token_count|output_token_count)"\s*:/, health)) {
    if (!row?.sessionId) continue;
    let item;
    if (row.type === "assistant" && row.uuid && row.usageMetadata) {
      const usage = row.usageMetadata;
      item = generation([row.sessionId, row.uuid].join(":"), row.timestamp, row.model,
        usage.promptTokenCount, usage.cachedContentTokenCount, usage.candidatesTokenCount,
        usage.thoughtsTokenCount, usage.toolUsePromptTokenCount);
    } else if (row.type === "system" && row.subtype === "ui_telemetry") {
      // The sidecar repeats the main assistant call. Only child executions are
      // additional requests, keyed by execution, never by the enclosing prompt.
      const api = row.systemPayload?.uiEvent;
      if (api?.["event.name"] !== "qwen-code.api_response" || !api.subagent_id || !api.execution_id) continue;
      item = generation([row.sessionId, api.subagent_id, api.execution_id].join(":"), row.timestamp, api.model,
        api.input_token_count, api.cached_content_token_count, api.output_token_count, api.thoughts_token_count);
    }
    if (item) rows.set(item.key, item);
  }
  return [...rows.values()];
}

export async function readOpenClaw(file, health) {
  const rows = new Map();
  for await (const row of logEvents(file, /"usage"\s*:/, health)) {
    const message = row?.message;
    if (row?.type !== "message" || !row.id || message?.role !== "assistant" || !message.usage) continue;
    const { input, output, cacheRead, cacheWrite } = message.usage;
    // The native normalized input excludes both cached reads and writes.
    const item = event([basename(file), row.id].join(":"), message.timestamp ?? row.timestamp, message.model,
      count(input) + count(cacheRead) + count(cacheWrite), cacheRead, output, cacheWrite);
    if (item) rows.set(item.key, item);
  }
  return [...rows.values()];
}

export async function readBuddy(file, health) {
  const rows = [];
  for await (const row of logEvents(file, /"rawUsage"\s*:/, health)) {
    const detail = row.providerData ?? {};
    const raw = detail.rawUsage;
    if (!raw) continue;
    const usage = detail.usage ?? {};
    const cached = row.message?.usage?.cache_read_input_tokens ??
      (raw.prompt_cache_hit_tokens || raw.cache_read_input_tokens || raw.cached_tokens);
    const input = usage.inputTokens ?? raw.prompt_tokens;
    const output = usage.outputTokens ?? raw.completion_tokens;
    const identity = detail.conversationRequestId && detail.stepSeq != null
      ? [detail.conversationRequestId, detail.stepSeq]
      : [detail.messageId ?? row.id ?? basename(file), row.timestamp, input, output];
    const result = event(identity.join(":"), row.timestamp, detail.requestModelId ?? detail.model ?? detail.requestModelName,
      input, cached, output, raw.cache_creation_input_tokens || raw.prompt_cache_write_tokens);
    if (result) rows.push(result);
  }
  return rows;
}

export async function readClaude(file, health) {
  const rows = new Map();
  for await (const row of logEvents(file, /"usage"\s*:/, health)) {
    const message = row.message;
    const usage = message?.usage;
    if (row.type !== "assistant" || !usage) continue;
    const cached = count(usage.cache_read_input_tokens);
    const written = count(usage.cache_creation_input_tokens);
    const identity = [row.requestId ?? message.id ?? row.uuid ?? row.timestamp, message.id ?? ""].join(":");
    const result = event(identity, row.timestamp, message.model, count(usage.input_tokens) + cached + written,
      cached, usage.output_tokens, written);
    if (result) rows.set(result.key, result);
  }
  return [...rows.values()];
}

export function readOpenCode(file, health, cutoff) {
  const database = new DatabaseSync(file, { readOnly: true });
  const rows = [];
  try {
    for (const item of database.prepare("SELECT id, time_created, data FROM message WHERE time_created >= ?").iterate(cutoff)) {
      let message;
      try { message = JSON.parse(item.data); }
      catch { health.invalid++; continue; }
      const usage = message.tokens;
      if (message.role !== "assistant" || !usage) continue;
      const cached = count(usage.cache?.read);
      const written = count(usage.cache?.write);
      const result = event(item.id, item.time_created, message.modelID, count(usage.input) + cached + written,
        cached, count(usage.output) + count(usage.reasoning), written);
      if (result) rows.push(result);
    }
  } finally {
    database.close();
  }
  return rows;
}
