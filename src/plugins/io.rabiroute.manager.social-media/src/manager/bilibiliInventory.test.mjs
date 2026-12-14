import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
      pages: 1, scanned: 7, exhaustive: true, account: "秋雨之忆", accountId: "2557971", drafts: 0,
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
    sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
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
      return { available: true, account: "秋雨之忆", accountId: "2557971", total: 54, archives: [] };
    }
  });
  const check = operations.find(o => o.contract.operationId === "manager.social-media.check");
  // No credential file at Z:/none: the guard reports why instead of a bare invalid.
  const missing = await check.handler({ query: { platform: "bilibili", account: "秋雨之忆" } });
  assert.equal(missing.body.valid, false);
  assert.match(String(missing.body.output), /凭据/);
  assert.equal(inventoryCalls, 0, "must not query the network without a credential");
});

test("a matching account is valid and a different one is not", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-check-"));
  fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
  try {
    const { createSocialMediaOperations } = await import("./socialMediaOperations.mjs");
    const operations = createSocialMediaOperations({
      config: {}, dataRoot: root,
      bilibiliInventory: async () => ({ available: true, account: "秋雨之忆", accountId: "2557971",
        total: 54, archives: [] })
    });
    const check = operations.find(o => o.contract.operationId === "manager.social-media.check");
    const good = await check.handler({ query: { platform: "bilibili", account: "秋雨之忆" } });
    assert.equal(good.body.valid, true);
    assert.match(String(good.body.output), /秋雨之忆/);
    // The credential belongs to one account; another name must not read as valid.
    const wrong = await check.handler({ query: { platform: "bilibili", account: "someone-else" } });
    assert.equal(wrong.body.valid, false);
    assert.match(String(wrong.body.output), /不符/);
    // Matching by numeric id works too, since the account label can be renamed.
    const byId = await check.handler({ query: { platform: "bilibili", account: "2557971" } });
    assert.equal(byId.body.valid, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the keyword selects one edition and reports duplicate: true", async () => {
  const inventory = createBilibiliInventory({
    env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: "fixture",
    runScript: async () => ({ ok: true, stderr: "", stdout: JSON.stringify({
      page: { pn: 1, ps: 20, count: 54 },
      rows: [
        { aid: 1, bvid: "BV14QWa6cEGL", title: "谷歌发布 Gemini 4 Hydrogen｜大肥鱼AI早报 11.13",
          state: 0, createdAt: 1699999999, publishedAt: 1700000000, durationSeconds: 253 },
        { aid: 2, bvid: "BV1H1WW6AEri", title: "DeepSeek 辟谣 V4.1 灰测", state: 0,
          createdAt: 1699999999, publishedAt: 1700000000, durationSeconds: 147 }
      ] }) })
  });
  // The credential check would refuse before the runner; a fixture credential keeps it reachable.
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-inv-"));
  fs.mkdirSync(path.join(root, "bilibili-inventory"), { recursive: true });
  fs.writeFileSync(path.join(root, "bilibili-inventory", "credential.json"), JSON.stringify({
    sessdata: "example-sessdata", bili_jct: "example-bili-jct-0123456789", dedeuserid: "2557971" }));
  try {
    const withFixture = createBilibiliInventory({
      env: { RABIROUTE_BILIBILI_PYTHON: process.execPath }, dataRoot: root,
      runScript: async () => ({ ok: true, stderr: "", stdout: JSON.stringify({
        page: { pn: 1, ps: 20, count: 54 },
        rows: [
          { aid: 1, bvid: "BV14QWa6cEGL", title: "谷歌发布 Gemini 4 Hydrogen｜大肥鱼AI早报 11.13",
            state: 0, createdAt: 1699999999, publishedAt: 1700000000, durationSeconds: 253 },
          { aid: 2, bvid: "BV1H1WW6AEri", title: "DeepSeek 辟谣 V4.1 灰测", state: 0,
            createdAt: 1699999999, publishedAt: 1700000000, durationSeconds: 147 }
        ] }) })
    });
    const hit = await withFixture({ status: "all", keyword: "11.13" });
    assert.equal(hit.available, true);
    assert.equal(hit.duplicate, true);
    assert.equal(hit.matches, 1);
    assert.equal(hit.archives[0].bvid, "BV14QWa6cEGL");
    const miss = await withFixture({ status: "all", keyword: "12.01" });
    assert.equal(miss.duplicate, false);
    assert.equal(miss.matches, 0);
    assert.equal(miss.total, 54);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.ok(typeof inventory === "function");
});
