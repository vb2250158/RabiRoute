import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createBilibiliInventory, describeArchiveState, locateInventoryPython } from "./bilibiliInventory.mjs";

test("archive states map to the words the publishing rules use", () => {
  assert.equal(describeArchiveState(0), "published");
  assert.equal(describeArchiveState(-1), "under-review");
  assert.equal(describeArchiveState(-2), "rejected");
  assert.equal(describeArchiveState(-30), "draft");
  assert.equal(describeArchiveState(-100), "draft");
  // An unrecognized state must not look publishable or clean.
  assert.equal(describeArchiveState(999), "unknown");
});

test("a missing credential is reported as unavailable, never as 'no duplicates'", async () => {
  const inventory = createBilibiliInventory({ env: {}, dataRoot: "Z:/does-not-exist" });
  const result = await inventory({ status: "all" });
  assert.equal(result.available, false);
  assert.match(result.reason, /凭据/);
  // The point of the guard: an unreadable account must not answer "duplicate: false".
  assert.equal(result.duplicate, undefined);
});

test("an explicit interpreter is preferred over the fallback candidates", () => {
  const located = locateInventoryPython(
    { env: { RABIROUTE_BILIBILI_PYTHON: "C:/explicit/python.exe", RABIROUTE_BILIBILI_MCP_ROOT: "C:/mcp" } },
    candidate => candidate === "C:/explicit/python.exe" || candidate.startsWith("C:/mcp")
  );
  assert.equal(located, "C:/explicit/python.exe");
});

test("the MCP-installed interpreter is found when nothing is configured", () => {
  const located = locateInventoryPython({ env: {} },
    candidate => candidate.endsWith("C:/Projects/bilibili-mcp/.venv/Scripts/python.exe"));
  assert.match(located, /bilibili-mcp/);
});

test("Rabi's own component interpreter wins over an outside project checkout", () => {
  const env = { LOCALAPPDATA: "C:/Users/x/AppData/Local" };
  // Both exist: the managed component must be chosen so removing the old project cannot
  // silently disable duplicate checks.
  const located = locateInventoryPython({ env }, candidate =>
    candidate.includes("bilibili-inventory") || candidate.includes("bilibili-mcp"));
  assert.match(located, /bilibili-inventory/);
});

test("no interpreter at all is reported instead of failing silently", () => {
  assert.equal(locateInventoryPython({ env: {} }, () => false), "");
});

test("the operations handler awaits the inventory instead of returning a Promise", async () => {
  const { createSocialMediaOperations } = await import("./socialMediaOperations.mjs");
  // A missing await here silently reported "unavailable" for a working account, because the
  // handler read `.available` off a pending Promise.
  const operations = createSocialMediaOperations({
    config: {}, dataRoot: "Z:/none",
    bilibiliInventory: async () => ({ available: true, status: "all", page: 1, total: 7,
      pages: 1, scanned: 7, exhaustive: true, account: "示例创作者", accountId: "101", drafts: 0,
      counts: { published: 6, draft: 1, underReview: 0 },
      matches: 1, duplicate: true, archives: [{ aid: 1, bvid: "BV1xx", title: "t", status: "published",
        createdAt: "", publishedAt: "", durationSeconds: 1 }] })
  });
  const read = operations.find(item => item.contract.operationId === "manager.social-media.bilibili.inventory.read");
  const result = await read.handler({ query: { status: "all", size: 2 } });
  assert.equal(result.body.available, true);
  assert.equal(result.body.total, 7);
  assert.equal(result.body.exhaustive, true);
  assert.equal(result.body.duplicate, true);
  assert.equal(result.body.archives[0].bvid, "BV1xx");
});

test("an unverifiable walk is a failure, never an empty archive list", async () => {
  const { createBilibiliInventory } = await import("./bilibiliInventory.mjs");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-strict-"));
  fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "101" }));
  try {
    // The Python side reports a shifted page as an error; the module must surface it.
    const inventory = createBilibiliInventory({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: true, stderr: "", stdout: JSON.stringify({ error: "稿件分页在查询过程中发生变化，请重新只读对账" }) })
    });
    const result = await inventory({ status: "all", keyword: "11.13" });
    assert.equal(result.available, false);
    assert.match(result.reason, /变化/);
    // Crucially: no "duplicate: false" that a caller could act on.
    assert.equal(result.duplicate, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the check operation asks the credential Bilibili submissions actually use", async () => {
  const { createSocialMediaOperations } = await import("./socialMediaOperations.mjs");
  // A working Bilibili account must not report `invalid` just because `sau`'s biliup session
  // was never created: submission reads the SDK credential instead.
  let inventoryCalls = 0;
  const operations = createSocialMediaOperations({
    config: {}, dataRoot: "Z:/none",
    bilibiliInventory: async () => {
      inventoryCalls++;
      return { available: true, account: "示例创作者", accountId: "101", total: 54, archives: [] };
    }
  });
  const check = operations.find(o => o.contract.operationId === "manager.social-media.check");
  // No credential file at Z:/none: the guard reports why instead of a bare invalid.
  const missing = await check.handler({ query: { platform: "bilibili", account: "示例创作者" } });
  assert.equal(missing.body.valid, false);
  assert.match(String(missing.body.output), /凭据/);
  assert.equal(inventoryCalls, 0, "must not query the network without a credential");
});

test("a matching account is valid and a different one is not", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-check-"));
  fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "101" }));
  try {
    const { createSocialMediaOperations } = await import("./socialMediaOperations.mjs");
    const operations = createSocialMediaOperations({
      config: {}, dataRoot: root,
      bilibiliInventory: async () => ({ available: true, account: "示例创作者", accountId: "101",
        total: 54, archives: [] })
    });
    const check = operations.find(o => o.contract.operationId === "manager.social-media.check");
    const good = await check.handler({ query: { platform: "bilibili", account: "示例创作者" } });
    assert.equal(good.body.valid, true);
    assert.match(String(good.body.output), /示例创作者/);
    // The credential belongs to one account; another name must not read as valid.
    const wrong = await check.handler({ query: { platform: "bilibili", account: "someone-else" } });
    assert.equal(wrong.body.valid, false);
    assert.match(String(wrong.body.output), /不符/);
    // Matching by numeric id works too, since the account label can be renamed.
    const byId = await check.handler({ query: { platform: "bilibili", account: "101" } });
    assert.equal(byId.body.valid, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureInventory(t, runScript) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-inv-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "bilibili-inventory"));
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", dedeuserid: "101" }));
  return createBilibiliInventory({ env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root, runScript });
}

const reply = data => ({ ok: true, stdout: JSON.stringify({ identity: { mid: "101" }, ...data }) });
const rows = [{ aid: 1, title: "第 1 期" }, { aid: 2, title: "第 2 期", bvid: "BV1TEST00001" }];

test("a duplicate search walks from page one, even if a caller passed an offset", async t => {
  const calls = [];
  const inventory = fixtureInventory(t, async (_python, _args, input) => {
    calls.push(JSON.parse(input));
    return reply({ page: { pn: 1, count: 2 }, pages: 2, rows });
  });
  const hit = await inventory({ expectedUid: "101", status: "all", page: 2, size: 1, keyword: "第 2 期" });
  assert.equal(calls[0].page, 1);
  assert.equal(calls[0].exhaustive, true);
  assert.equal(hit.available, true);
  assert.equal(hit.duplicate, true);
  assert.equal(hit.matches, 1);
  assert.equal(hit.archives[0].bvid, "BV1TEST00001");
  const miss = await inventory({ keyword: "第 3 期" });
  assert.equal(miss.duplicate, false);
  assert.equal(miss.matches, 0);
  assert.equal(miss.total, 2);
});

test("a partial, malformed, or repeated page cannot prove the absence of duplicates", async t => {
  let output;
  const inventory = fixtureInventory(t, async () => reply(output));
  for (output of [
    { page: { count: 54 }, rows }, { page: { count: 1 }, rows: [] }, { rows: [] },
    { page: { count: 0 } }, { page: { pn: 2, count: 2 }, rows },
    { page: { count: 2 }, rows: [rows[0], rows[0]] }, { page: { count: 2 }, rows: [rows[0], null] },
    { page: { count: 1 }, rows: [{ aid: 1 }] }
  ]) {
    for (const query of [{ keyword: "第 3 期" }, { exhaustive: true }]) {
      const result = await inventory(query);
      assert.equal(result.available, false);
      assert.equal(result.duplicate, undefined);
    }
  }
  output = { page: { count: 0 }, rows: [] };
  assert.equal((await inventory({ keyword: "第 3 期" })).duplicate, false);
});

test("ordinary filtered pagination may legitimately cover less than the total", async t => {
  let request;
  const inventory = fixtureInventory(t, async (_python, _args, input) => {
    request = JSON.parse(input);
    return reply({ page: { pn: 2, count: 54 }, rows: [rows[0], null, { ...rows[1], createdAt: 1e25 }] });
  });
  const result = await inventory({ page: 2, size: 3, status: "published" });
  assert.equal(request.page, 2);
  assert.equal(result.exhaustive, false);
  assert.equal(result.available, true);
  assert.equal(result.total, 54);
  assert.deepEqual(result.archives.map(r => r.title), rows.map(r => r.title));
});

test("verify the requested and returned UID and redact SDK failures", async t => {
  let calls = 0;
  const inventory = fixtureInventory(t, async () => {
    ++calls;
    if (calls === 1) return reply({ identity: { mid: "102" }, page: { count: 0 }, rows: [] });
    if (calls === 2) return { ok: false, stderr: "private-data-marker" };
    if (calls === 3) return reply({ error: "private-data-marker" });
    throw new Error("private-data-marker");
  });
  assert.equal((await inventory({ expectedUid: "102" })).available, false);
  assert.equal(calls, 0);
  for (let i = 0; i < 4; ++i) {
    const result = await inventory({ expectedUid: "101", keyword: "第 1 期" });
    assert.equal(result.available, false);
    assert.doesNotMatch(JSON.stringify(result), /private-data-marker/);
  }
});

const sdkPython = process.env.RABIROUTE_BILIBILI_TEST_PYTHON;
test("offline SDK inventory distinguishes an early empty page from ordinary filtered pagination", {
  skip: !sdkPython && "Set RABIROUTE_BILIBILI_TEST_PYTHON to run the offline SDK contract test."
}, async t => {
  const mocks = `
from unittest.mock import AsyncMock
from bilibili_api import creative_center as cc, user
user.get_self_info = AsyncMock(return_value={'mid': 101, 'name': '示例'})
cc.get_video_draft_upload_manager_info = AsyncMock(return_value=[])
async def page(cred, pn, ps, order, status):
    total = 3 if status == cc.UploadManagerStatus.ALL else 2
    rows = [{'Archive': {'aid': pn, 'title': '第' + str(pn) + '期'}}] if pn < 3 else []
    return {'page': {'count': total, 'pn': pn}, 'class': {'pubed': 2, 'is_pubing': 1, 'not_pubed': 0}, 'arc_audits': rows}
cc.get_video_upload_manager_info = page
`;
  const inventory = fixtureInventory(t, async (_file, args, input) => {
    const result = spawnSync(sdkPython, ["-I", "-B", ...args.slice(0, -1), mocks + args.at(-1)],
      { input, encoding: "utf8", windowsHide: true, timeout: 15_000 });
    return { ok: result.status === 0, stdout: result.stdout };
  });
  const query = { expectedUid: "101", keyword: "第2期", size: 1 };
  const incomplete = await inventory(query);
  assert.equal(incomplete.available, false);
  assert.match(incomplete.reason, /清单不完整/);
  const complete = await inventory({ ...query, status: "published" });
  assert.equal(complete.available, true);
  assert.equal(complete.pages, 2);
  assert.equal(complete.duplicate, true);
  const filtered = await inventory({ expectedUid: "101", page: 2, status: "published", size: 1 });
  assert.equal(filtered.available, true);
  assert.equal(filtered.scanned, 1);
  assert.equal(filtered.archives[0].title, "第2期");
});
