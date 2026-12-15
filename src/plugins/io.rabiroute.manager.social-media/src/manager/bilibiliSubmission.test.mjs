import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createBilibiliSubmission, validateSubmission } from "./bilibiliSubmission.mjs";

function fixtureFiles(root) {
  const video = path.join(root, "clip.mp4");
  const cover = path.join(root, "cover.jpg");
  fs.writeFileSync(video, "fixture");
  fs.writeFileSync(cover, "fixture");
  return { video, cover };
}

test("the required field set is enforced before any upload starts", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub-"));
  try {
    const { video, cover } = fixtureFiles(root);
    assert.match(validateSubmission({}).error, /视频文件/);
    assert.match(validateSubmission({ file: video }).error, /标题/);
    assert.match(validateSubmission({ file: video, title: "x".repeat(81) }).error, /80/);
    assert.match(validateSubmission({ file: video, title: "t" }).error, /分区/);
    assert.match(validateSubmission({ file: video, title: "t", tid: 231 }).error, /标签/);
    // A Bilibili submission needs a cover; the CLI could not even express the 4:3 one.
    assert.match(validateSubmission({ file: video, title: "t", tid: 231, tags: ["a"] }).error, /封面/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("original and reprint are mutually exclusive with their source rule", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub2-"));
  try {
    const { video, cover } = fixtureFiles(root);
    const base = { file: video, title: "t", tid: 231, tags: ["a"], cover };
    assert.match(validateSubmission({ ...base, original: false }).error, /转载.*来源/);
    assert.match(validateSubmission({ ...base, original: true, source: "x" }).error, /原创.*来源/);
    assert.equal(validateSubmission({ ...base, original: true }).error, undefined);
    assert.equal(validateSubmission({ ...base, original: false, source: "https://example.test" }).error, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scheduling keeps the platform's two-hour and fifteen-day window", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub3-"));
  try {
    const { video, cover } = fixtureFiles(root);
    const base = { file: video, title: "t", tid: 231, tags: ["a"], cover, original: true };
    const now = Math.floor(Date.now() / 1000);
    assert.match(validateSubmission({ ...base, delayTime: now + 60 }).error, /两小时/);
    assert.match(validateSubmission({ ...base, delayTime: now + 20 * 86400 }).error, /15 天/);
    assert.equal(validateSubmission({ ...base, delayTime: now + 86400 }).error, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the validated field set retains the AI declaration and both cover paths", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub4-"));
  try {
    const { video, cover } = fixtureFiles(root);
    const result = validateSubmission({ file: video, title: "标题", desc: "简介", tid: 231,
      tags: ["AI", "早报"], cover, cover43: cover, original: true, noReprint: true,
      neutralMark: "含AI生成内容" });
    assert.equal(result.error, undefined);
    assert.equal(result.params.original, true);
    assert.equal(result.params.noReprint, true);
    assert.equal(result.params.neutralMark, "含AI生成内容");
    assert.deepEqual(result.params.tags, ["AI", "早报"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a missing credential is refused without touching the network", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-no-credential-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { video, cover } = fixtureFiles(root);
  const submit = createBilibiliSubmission({ env: {}, dataRoot: root,
    runScript: async () => assert.fail("must not run") });
  const result = await submit({ file: video, title: "t", tid: 231, cover, tags: ["a"] });
  assert.equal(result.submitted, false);
  assert.equal(result.uncertain, false);
  assert.match(result.error, /凭据/);
});

test("a timeout is uncertain, never a clean failure", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub5-"));
  try {
    const { video, cover } = fixtureFiles(root);
    fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
    fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "101" }));
    const submit = createBilibiliSubmission({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: false, stdout: "", stderr: "上传超时。" })
    });
    const result = await submit({ file: video, title: "t", tid: 231, cover, tags: ["a"] });
    assert.equal(result.submitted, false);
    // The post may exist: the caller must check the inventory, not retry.
    assert.equal(result.uncertain, true);
    assert.match(result.error, /不要直接重投/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a submission without a usable BV id is uncertain", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub6-"));
  try {
    const { video, cover } = fixtureFiles(root);
    fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
    fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "101" }));
    const submit = createBilibiliSubmission({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: true, stderr: "", stdout: JSON.stringify({ ok: true, result: { aid: 123 } }) })
    });
    const result = await submit({ file: video, title: "t", tid: 231, cover, tags: ["a"] });
    assert.equal(result.uncertain, true);
    assert.match(result.error, /创作中心核对/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a confirmed submission returns the BV id", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-sub7-"));
  try {
    const { video, cover } = fixtureFiles(root);
    fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
    fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "101" }));
    const submit = createBilibiliSubmission({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: true, stderr: "",
        stdout: JSON.stringify({ ok: true, result: { bvid: "BV1TEST00001", aid: 123 } }) })
    });
    const result = await submit({ file: video, title: "早报", tid: 231, cover, tags: ["AI"] });
    assert.equal(result.submitted, true);
    assert.equal(result.uncertain, false);
    assert.equal(result.bvid, "BV1TEST00001");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureSubmission(t, runScript, biliJct = "example-jct") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-测试-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "data.bin");
  const cover = path.join(root, "横版");
  const cover43 = path.join(root, "副图.bin");
  for (const item of [file, cover, cover43]) fs.writeFileSync(item, "fixture");
  fs.mkdirSync(path.join(root, "bilibili-inventory"));
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", bili_jct: biliJct, dedeuserid: "101" }));
  const submit = createBilibiliSubmission({ env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root, runScript });
  return { submit, input: { file, fileName: "中文成片.mp4", cover, cover43, expectedUid: "101", tid: 231,
    title: "示例投稿 🐟", tags: ["示例"], desc: "中文简介", neutralMark: "含AI生成内容" } };
}

test("the expected UID and submission authorization are checked before the runner", async t => {
  let calls = 0;
  const runner = async () => { ++calls; };
  const { submit, input } = fixtureSubmission(t, runner);
  for (const expectedUid of ["102", "", 101]) {
    const result = await submit({ ...input, expectedUid });
    assert.equal(result.uncertain, false);
    assert.match(result.error, /账号不符/);
  }
  const missing = fixtureSubmission(t, runner, "");
  assert.match((await missing.submit(missing.input)).error, /授权不完整/);
  assert.equal(calls, 0);
});

test("managed video copies retain the original suffix, are isolated and cleaned on unknown outcomes", async t => {
  let tempDir, observed;
  const { submit, input } = fixtureSubmission(t, async (_python, args, payload) => {
    const raw = JSON.parse(payload);
    tempDir = raw.tempDir;
    observed = { suffix: path.extname(raw.file), bytes: fs.readFileSync(raw.file, "utf8"),
      originalLinks: fs.statSync(input.file).nlink, title: raw.title, uid: raw.userId, utf8: args.includes("utf8") };
    throw new Error("private-data-marker");
  });
  const result = await submit(input);
  assert.equal(result.uncertain, true);
  assert.doesNotMatch(JSON.stringify(result), /private-data-marker/);
  assert.deepEqual(observed, { suffix: ".mp4", bytes: "fixture", originalLinks: 1, title: input.title, uid: "101", utf8: true });
  assert.equal(fs.existsSync(tempDir), false);
  assert.equal(fs.readFileSync(input.file, "utf8"), "fixture");
});

test("only known rejections are definitive; SDK errors and bad receipts are never echoed", async t => {
  let response;
  const { submit, input } = fixtureSubmission(t, async () => response);
  const marker = "private-data-marker";
  for (const stdout of ["", "null", "{}", "not-json", JSON.stringify({ ok: true, result: { token: marker } }),
    JSON.stringify({ ok: false, reason: "upload", error: marker }), JSON.stringify({ ok: false, reason: marker })]) {
    response = { ok: true, stdout };
    const result = await submit(input);
    assert.equal(result.uncertain, true);
    assert.equal(result.safeReason, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private-data-marker/);
  }
  response = { ok: false, stderr: marker };
  const failure = await submit(input);
  assert.equal(failure.uncertain, true);
  assert.equal(failure.safeReason, undefined);
  assert.doesNotMatch(JSON.stringify(failure), /private-data-marker/);
  for (const reason of ["account", "rejected"]) {
    response = { ok: true, stdout: JSON.stringify({ ok: false, reason, code: -101, error: marker }) };
    const result = await submit(input);
    assert.equal(result.uncertain, false);
    assert.equal(result.submitted, false);
    assert.equal(result.safeReason, result.error);
    assert.doesNotMatch(JSON.stringify(result), /private-data-marker/);
  }
});

// Run this additional wire-level regression only with an explicitly selected test SDK. All
// credentials and media are synthetic. Mock the HTTP transport, not VideoMeta or _submit().
const sdkPython = process.env.RABIROUTE_BILIBILI_TEST_PYTHON;
const offlineSdk = `
import base64, io, json, os, sys
from types import SimpleNamespace
from unittest.mock import AsyncMock
from PIL import Image
from bilibili_api import request_settings, user, video_uploader as vu
from bilibili_api.utils import network

def offline(event, args):
    # Windows asyncio uses a loopback socket pair to wake its own event loop.
    if event == 'socket.getaddrinfo' or (event == 'socket.connect' and args[1][0] not in ('127.0.0.1', '::1')):
        raise AssertionError('network is disabled')
sys.addaudithook(offline)
request_settings.set_enable_auto_buvid(False)
request_settings.set_enable_bili_ticket(False)
user.get_self_info = AsyncMock(return_value={'mid': 101})
async def upload_page(self, page):
    assert os.path.basename(page.path) == 'video.mp4' and page.get_size() == 7
    return {'filename': 'mock-video', 'cid': 42}
vu.VideoUploader._upload_page = upload_page

async def request(**options):
    url, data = options['url'], options['data']
    if url.endswith('/cover/up'):
        image = Image.open(io.BytesIO(base64.b64decode(data['cover'].split(',')[1])))
        print(json.dumps({'coverSize': image.size}))
        payload = {'url': 'https://example.test/' + str(image.width)}
    else:
        assert url.endswith('/add/v3') and options['method'] == 'POST'
        body = json.loads(data)
        print(json.dumps({'archive': {k: body[k] for k in ('cover','cover43','creation_statement','neutral_mark','title','desc','tag','copyright','no_reprint','videos') if k in body}}))
        if outcome == 'lost':
            raise TimeoutError('private-data-marker')
        if outcome == 'rejected':
            return network.BiliAPIResponse(200, {}, {}, b'{"code":21517,"message":"private-data-marker"}', url)
        payload = {'bvid': 'BV1TEST00001', 'aid': 123}
    return network.BiliAPIResponse(200, {}, {}, json.dumps({'code': 0, 'data': payload}).encode(), url)
network.get_client = vu.get_client = lambda: SimpleNamespace(request=request)
`;

test("offline bilibili-api-python submits two independent covers and the structured AI statement", {
  skip: !sdkPython && "Set RABIROUTE_BILIBILI_TEST_PYTHON to run the offline SDK contract test."
}, async t => {
  let transcript, failed, swap = false, outcome = "accepted";
  const { submit, input } = fixtureSubmission(t, async (_python, args, payload) => {
    const raw = JSON.parse(payload);
    const pictures = `\noutcome = ${JSON.stringify(outcome)}\nImage.new('RGB', (160, 90)).save(${JSON.stringify(raw.cover)}, format='PNG')\n`
      + `Image.new('RGB', (${swap ? 160 : 120}, 90)).save(${JSON.stringify(input.cover43)}, format='JPEG')\n`;
    const result = spawnSync(sdkPython, ["-I", "-B", ...args.slice(0, -1), offlineSdk + pictures + args.at(-1)],
      { input: payload, encoding: "utf8", windowsHide: true, timeout: 15_000 });
    failed = result.error?.message || (result.status !== 0 ? result.stderr : "");
    transcript = result.stdout?.trim().split("\n").slice(0, -1).map(line => JSON.parse(line));
    return { ok: !failed, stdout: result.stdout };
  });
  const result = await submit(input);
  assert.equal(failed, "");
  assert.equal(result.bvid, "BV1TEST00001");
  assert.deepEqual(transcript, [{ coverSize: [120, 90] }, { coverSize: [160, 90] }, { archive: {
    cover: "https://example.test/160", cover43: "https://example.test/120", creation_statement: { id: 1 },
    title: input.title, desc: input.desc, tag: "示例", copyright: 1, no_reprint: 1,
    videos: [{ title: input.title, desc: "", filename: "mock-video", cid: 42 }]
  } }]);
  const standard = await submit({ ...input, neutralMark: "作者声明：该视频使用人工智能合成技术" });
  assert.equal(standard.submitted, true);
  assert.deepEqual(transcript[2].archive.creation_statement, { id: 1 });
  assert.equal(transcript[2].archive.neutral_mark, undefined);
  swap = true;
  const bad = await submit(input);
  assert.match(bad.error, /4:3/);
  assert.equal(bad.uncertain, false);
  assert.deepEqual(transcript, [], "reject both covers before uploading either one");
  const single = await submit({ ...input, cover43: undefined, neutralMark: "" });
  assert.equal(single.submitted, true);
  assert.equal(transcript.length, 2);
  assert.equal(transcript[1].archive.cover43, undefined);
  assert.equal(transcript[1].archive.creation_statement, undefined);
  swap = false;
  outcome = "lost";
  const lost = await submit(input);
  assert.equal(lost.uncertain, true);
  assert.doesNotMatch(JSON.stringify(lost), /private-data-marker/);
  outcome = "rejected";
  const rejected = await submit(input);
  assert.equal(rejected.uncertain, false);
  assert.match(rejected.safeReason, /21517/);
  assert.doesNotMatch(JSON.stringify(rejected), /private-data-marker/);
});
