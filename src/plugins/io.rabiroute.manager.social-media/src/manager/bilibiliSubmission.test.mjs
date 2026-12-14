import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

test("the full field set reaches the SDK, including the AI declaration", () => {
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
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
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
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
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
      sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
    const submit = createBilibiliSubmission({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: true, stderr: "",
        stdout: JSON.stringify({ ok: true, result: { bvid: "BV1H1WW6AEri", aid: 117584326302244 } }) })
    });
    const result = await submit({ file: video, title: "早报", tid: 231, cover, tags: ["AI"] });
    assert.equal(result.submitted, true);
    assert.equal(result.uncertain, false);
    assert.equal(result.bvid, "BV1H1WW6AEri");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
