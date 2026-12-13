import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { synthesizeTrack } from "./workbenchSpeech.mjs";

// All provider responses are synthetic silence. No speech service or media files are used.
function silence(rate = 48000, frames = rate / 10, channels = 1, junk = false) {
  const block = 2 * channels;
  const dataAt = junk ? 46 : 36;
  const wav = Buffer.alloc(dataAt + 8 + frames * block);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * block, 28);
  wav.writeUInt16LE(block, 32);
  wav.writeUInt16LE(16, 34);
  if (junk) {
    wav.write("JUNK", 36);
    wav.writeUInt32LE(1, 40);
  }
  wav.write("data", dataAt);
  wav.writeUInt32LE(frames * block, dataAt + 4);
  return wav;
}

const script = (...segments) => JSON.stringify({ segments });
const first = { id: "Intro_1", text: "第一句", pauseAfterMs: 375 };
const second = { id: "2-out", text: "第二句", pauseAfterMs: 2000 };
const settings = { model: "fixture", voice: "voice-a", speed: 1.1 };

async function temporaryDirectory(t) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "workbench-speech-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function checkTrack({ wav, timing }, frames) {
  assert.ok(Buffer.isBuffer(wav));
  assert.deepEqual(wav, silence(48000, frames));
  assert.equal(timing.schemaVersion, 1);
  assert.equal(timing.sampleRate, 48000);
  assert.equal(timing.durationSeconds, frames / 48000);
  assert.equal(timing.audioSha256, createHash("sha256").update(wav).digest("hex"));
}

test("JSON composes normalized mono PCM on sample boundaries, without a trailing pause", async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const third = { id: "a".repeat(64), text: "<[哦]>第三句" };
  const result = await synthesizeTrack({ ...settings, signal,
    prompt: ` \n${script(first, { ...second, pauseAfterMs: 1 }, third)}\n`,
    synthesize: async (request, passedSignal) => {
      assert.equal(passedSignal, signal);
      calls.push(request);
      return [silence(32000, 3200, 2, true), silence(24000, 1200), silence(48000, 1)][calls.length - 1];
    } });
  assert.deepEqual(calls, [first.text, second.text, "哦第三句"].map(input => ({ ...settings, input })));
  checkTrack(result, 25249);
  assert.equal(result.cacheHits, 0);
  assert.deepEqual(result.timing.segments, [
    { id: first.id, start: 0, end: 0.475, speechStart: 0, speechEnd: 0.1 },
    { id: second.id, start: 0.475, end: 0.526, speechStart: 0.475, speechEnd: 0.525 },
    { id: third.id, start: 0.526, end: 25249 / 48000, speechStart: 0.526, speechEnd: 25249 / 48000 },
  ]);
});

test("plain text follows the Web card's cue, boundary and consecutive pause rules", async () => {
  const calls = [];
  const synthesize = async ({ input }) => { calls.push(input); return silence(32000); };
  const run = prompt => synthesizeTrack({ ...settings, prompt, synthesize });
  checkTrack(await run("甲<[嗯]><[啊]><[哦]><[唉]>乙"), 4800);
  const result = await run("<#1#><#2#>你好<#0.5#>这里<[嗯]><#1#>");
  checkTrack(result, 230400);
  assert.deepEqual(calls, ["甲嗯啊哦唉乙", "你好", "这里", "嗯"]);
  assert.equal(result.timing.segments[0].start, 0);
  assert.equal(result.timing.segments[0].speechStart, 3);
  assert.equal(result.timing.segments[1].start, 3.6);
  assert.equal(result.timing.segments.at(-1).end, 4.8);
  const pauses = await run("<#0.5#><#1#><#2#>");
  checkTrack(pauses, 168000);
  assert.deepEqual(pauses.timing.segments, []);
  assert.equal(calls.length, 4);
});

test("a valid but empty script explains the upstream problem without requesting speech", async () => {
  await assert.rejects(synthesizeTrack({ ...settings, prompt: script(), synthesize: () => assert.fail('unexpected synthesis') }), /没有可朗读的段落.*上游/);
});

test("malformed or decorated scripts, instructions, invalid IDs and bad fields fail before any call", async () => {
  let calls = 0;
  const invalid = [null, {}, "", "   ", "{broken", "{}", "[]", "[1, 2]", script(), "{\"segments\":{}}",
    '{"segments":[{"id":"a","text":"台词","text":"覆盖"}]}',
    '{"segments":[],"segm\\u0065nts":[{"id":"a","text":"覆盖"}]}',
    `请念下面的 JSON：${script(first)}`, `\x60\x60\x60json\n${script(first)}\n\x60\x60\x60`,
    JSON.stringify([first]), JSON.stringify({ segments: [first], instructions: "metadata" }),
    script(first, second, first), script(first, null), script(first, []), script(first, "missing ID"),
    script(first, { ...second, instructions: "metadata" }), script(first, { ...second, text: script(first) }),
    ...[undefined, "", "-a", "_a", "../file", "中文", "a b", "a".repeat(65), 1].map(id => script(first, { ...second, id })),
    ...[null, {}, 12, " ", "\u0000", "内容<#1#>"].map(text => script(first, { ...second, text })),
    ...[null, true, "5", -1, 0.5, 2001].map(pauseAfterMs => script(first, { ...second, pauseAfterMs })),
  ];
  for (const prompt of invalid) {
    await assert.rejects(synthesizeTrack({ ...settings, prompt, synthesize: () => { calls++; return silence(); } }),
      /JSON|segments|pauseAfterMs|id|text|文字|台词|正文/);
  }
  assert.equal(calls, 0);
});

test("preflights bounded text and segment counts, and budgets include silence", async () => {
  let calls = 0;
  const synthesize = () => { calls++; return silence(8000, 300 * 8000); };
  for (const prompt of ["x".repeat(10001), "<#1#>".repeat(51), script(first, { ...second, text: "x".repeat(10000) }),
    script(...Array.from({ length: 257 }, (_, id) => ({ id: `${id}`, text: "x" })))]) {
    await assert.rejects(synthesizeTrack({ ...settings, prompt, synthesize }), /10000|50|256/);
  }
  assert.equal(calls, 0);
  await assert.rejects(synthesizeTrack({ ...settings, prompt: "甲<#0.5#>乙", synthesize }), /5 分钟/);
  assert.equal(calls, 1);
  await assert.rejects(synthesizeTrack({ ...settings, prompt: script(first, second), synthesize }), /10 分钟/);
  assert.equal(calls, 3);
});

test("rejects non-WAV, truncated RIFF/chunks, invalid PCM formats, empty or incomplete frames", async () => {
  const corrupt = (offset, value) => {
    const wav = silence();
    wav.writeUInt32LE(value, offset);
    return wav;
  };
  const halfFrame = silence(48000, 3);
  halfFrame.writeUInt16LE(2, 22);
  halfFrame.writeUInt16LE(4, 32);
  halfFrame.writeUInt32LE(192000, 28);
  const duplicateData = Buffer.concat([silence(), silence().subarray(36)]);
  duplicateData.writeUInt32LE(duplicateData.length - 8, 4);
  for (const bad of [null, "bad", Buffer.alloc(0), Buffer.alloc(44), silence().subarray(0, -1), silence(24000, 0),
    corrupt(0, 0), corrupt(8, 0), corrupt(12, 0), corrupt(16, 15), corrupt(16, 0xffffffff), corrupt(20, 0x10003),
    corrupt(24, 0), corrupt(28, 2), corrupt(32, 0x80001), corrupt(36, 0), corrupt(40, 999999), halfFrame, duplicateData]) {
    await assert.rejects(synthesizeTrack({ ...settings, prompt: "台词", synthesize: async () => bad }), /WAV|PCM/);
  }
});

test("segment cache ignores position, ID and pauses; scope, provider arguments, text and directory isolate it", async t => {
  const cacheDir = await temporaryDirectory(t);
  const calls = [];
  const options = { ...settings, cacheDir, cacheScope: "../source:revision-1",
    synthesize: ({ input }) => { calls.push(input); return silence(24000); } };
  const run = (prompt, extra) => synthesizeTrack({ ...options, prompt, ...extra });
  assert.equal((await run(script(first, second))).cacheHits, 0);
  const edited = await run(script({ ...second, pauseAfterMs: 2000 }, { ...first, id: "new" }));
  checkTrack(edited, 105600);
  assert.equal(edited.cacheHits, 2);
  assert.deepEqual(edited.timing.segments.map(s => s.id), [second.id, "new"]);
  assert.deepEqual(calls, [first.text, second.text]);
  for (const name of await fs.readdir(cacheDir)) {
    assert.doesNotMatch(name, /source|第一句|第二句|voice-a|\.tmp/);
    const file = await fs.readFile(path.join(cacheDir, name));
    for (const privateValue of [first.text, second.text, options.voice, options.cacheScope]) assert.ok(!file.includes(privateValue));
  }
  for (const extra of [{ model: "other" }, { voice: "other" }, { speed: 1 }, { cacheScope: "source:revision-2" },
    { cacheDir: path.join(cacheDir, "another") }]) {
    assert.equal((await run(script(first), extra)).cacheHits, 0);
    assert.equal((await run(script(first), extra)).cacheHits, 1);
  }
  assert.equal((await run(script(first, { ...second, text: "修改" }))).cacheHits, 1);
  assert.equal(calls.at(-1), "修改");
});

test("cache verifies content and expiry independently and only repairs the affected segment", async t => {
  const cacheDir = await temporaryDirectory(t);
  const calls = [];
  const run = prompt => synthesizeTrack({ ...settings, prompt, cacheDir, cacheScope: { source: "fixture", revision: 2 },
    synthesize: ({ input }) => { calls.push(input); return silence(); } });
  await run(script(first));
  const [name] = await fs.readdir(cacheDir);
  const file = path.join(cacheDir, name);
  const full = script(first, second);
  await run(full);
  const bytes = await fs.readFile(file);
  bytes[bytes.length - 1] ^= 1;
  await fs.writeFile(file, bytes);
  const repaired = await run(full);
  checkTrack(repaired, 27600);
  assert.equal(repaired.cacheHits, 1);
  assert.equal((await run(full)).cacheHits, 2);
  const expired = new Date(Date.now() - 24 * 3600000 - 1);
  await fs.utimes(file, expired, expired);
  assert.equal((await run(full)).cacheHits, 1);
  assert.deepEqual(calls, [first.text, second.text, first.text, first.text]);
});

test("bounded cache evicts only its own entries and tolerates a non-directory cache path", async t => {
  const cacheDir = await temporaryDirectory(t);
  const unrelated = path.join(cacheDir, "other.bin");
  await fs.writeFile(unrelated, "unrelated");
  const run = (prompt, dir = cacheDir) => synthesizeTrack({ ...settings, prompt, cacheDir: dir,
    cacheScope: "bounded", synthesize: () => silence(48000, 1) });
  await run(script(...Array.from({ length: 256 }, (_, id) => ({ id: `${id}`, text: `s${id}` }))));
  await run("s256");
  assert.equal((await fs.readdir(cacheDir)).length, 257);
  assert.equal((await run("uncached", unrelated)).cacheHits, 0);
  assert.equal(await fs.readFile(unrelated, "utf8"), "unrelated");
});

test("parallel writers leave one usable entry and do not follow a linked cache directory", async t => {
  const root = await temporaryDirectory(t);
  const cacheDir = path.join(root, "cache");
  const run = dir => synthesizeTrack({ ...settings, prompt: "并发", cacheDir: dir, cacheScope: "fixture", synthesize: () => silence() });
  await Promise.all([run(cacheDir), run(cacheDir)]);
  assert.equal((await run(cacheDir)).cacheHits, 1);
  assert.equal((await fs.readdir(cacheDir)).length, 1);
  const link = path.join(root, "link");
  await fs.symlink(cacheDir, link, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await run(link)).cacheHits, 0);
});

test("a cache root replaced by a link during synthesis cannot redirect writes or pruning", async t => {
  const root = await temporaryDirectory(t);
  const cacheDir = path.join(root, "cache");
  const other = path.join(root, "other");
  await fs.mkdir(other);
  const result = await synthesizeTrack({ ...settings, prompt: "测试", cacheDir, cacheScope: "isolation",
    async synthesize() {
      await fs.rmdir(cacheDir);
      await fs.symlink(other, cacheDir, process.platform === "win32" ? "junction" : "dir");
      return silence();
    } });
  checkTrack(result, 4800);
  assert.deepEqual(await fs.readdir(other), []);
});

test("provider failure or cancellation never delivers a partial track or caches a late response", async t => {
  const cacheDir = await temporaryDirectory(t);
  const controller = new AbortController();
  const options = { ...settings, cacheDir, prompt: script(first, second), cacheScope: "retry" };
  const calls = [];
  const aborted = () => synthesizeTrack({ ...options, signal: controller.signal, synthesize: ({ input }) => {
    calls.push(input);
    if (input === second.text) controller.abort();
    return silence();
  } });
  await assert.rejects(aborted(), { name: "AbortError" });
  await assert.rejects(aborted(), { name: "AbortError" });
  assert.deepEqual(calls, [first.text, second.text]);
  await assert.rejects(synthesizeTrack({ ...options, synthesize: () => { throw new Error("provider unavailable"); } }), /provider unavailable/);
  const retried = await synthesizeTrack({ ...options, synthesize: ({ input }) => { calls.push(input); return silence(); } });
  assert.equal(retried.cacheHits, 1);
  assert.deepEqual(calls, [first.text, second.text, second.text]);
  assert.equal((await fs.readdir(cacheDir)).length, 2);
});
