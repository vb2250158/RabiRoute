import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { restoreNodes } from "./restore-lan-agent-nodes.mjs";
import { loadReceipt, saveReceipt } from "./update-lan-agent-nodes.mjs";

function fixture(t, recordingStatus = () => ({ state: "ready" })) {
  const root = mkdtempSync(path.join(tmpdir(), "lan-restore-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, "receipt.json");
  const receipt = { schemaVersion: 1, version: "0.4.64", digest: "a".repeat(64), managerGuid: "test-manager",
    nodes: [{ nodeId: "selected", platform: "win32", state: "requested", requestedAt: "2026-01-01T00:00:00Z", terminals: [] },
      { nodeId: "other", platform: "win32", terminals: [] }] };
  saveReceipt(filename, receipt);
  const calls = [];
  const open = async guid => {
    assert.equal(guid, receipt.managerGuid);
    return { api: async (route, body) => {
      if (route === "/api/lan-agent/nodes") {
        return { nodes: receipt.nodes.map(({ nodeId }) => ({ nodeId, connected: true,
          releaseDigest: receipt.digest, version: receipt.version })) };
      }
      calls.push({ route, body });
      if (route.endsWith("/computer")) return recordingStatus();
      if (body?.action === "open") return { state: "running" };
      if (route.endsWith("/terminals")) return { sessions: [] };
      throw new Error("Unexpected test request");
    } };
  };
  const run = async (env = {}, flags = []) => {
    await restoreNodes([filename, "0", ...flags], { open, env });
    return loadReceipt(filename).nodes[0];
  };
  return { filename, receipt, run, calls };
}

test("recording check uses the active Codex thread only for the targeted node", async t => {
  const { filename, run, calls } = fixture(t);
  const node = await run({ CODEX_SHELL: "1", CODEX_THREAD_ID: "  test-thread  " });
  assert.equal(node.state, "recording-api-ready");
  assert.deepEqual(calls.map(c => c.route), ["/api/lan-agent/instances/selected/terminals",
    "/api/lan-agent/instances/selected/computer"]);
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[1].body.action, "recording.cache.status");
  assert.equal(calls[1].body.agentType, "codex");
  assert.equal(calls[1].body.id, "test-thread");
  assert.doesNotMatch(readFileSync(filename, "utf8"), /test-thread/);
  await run();
  assert.equal(calls.filter(c => c.route.endsWith("/computer")).length, 1);
});

test("a complete explicit identity overrides Codex, incomplete flags fail before any requests", async t => {
  const { run, calls } = fixture(t);
  const env = { CODEX_SHELL: "1", CODEX_THREAD_ID: "other-thread" };
  await assert.rejects(run(env, ["--id", "test-session"]), /--agent-type/);
  await assert.rejects(run(env, ["--agent-type", "agent", "--id", "  "]), /--id/);
  assert.equal(calls.length, 0);
  await run(env, ["--agent-type", "agent", "--id", "test-session"]);
  assert.equal(calls.at(-1).body.agentType, "agent");
  assert.equal(calls.at(-1).body.id, "test-session");
});

test("without a task, restore closed terminals first and retry the Windows check with the same receipt", async t => {
  const { filename, receipt, run, calls } = fixture(t);
  receipt.nodes[0].terminals.push({ originalId: "old", replacementId: "new", closed: true, shell: "cmd", cwd: "C:\\test" });
  saveReceipt(filename, receipt);
  const first = await run({ CODEX_THREAD_ID: "orphan" });
  assert.equal(first.state, "connected-on-target");
  assert.equal(first.terminals[0].restored, true);
  assert.equal(first.requestedAt, undefined);
  assert.match(first.error, /--agent-type.*--id/);
  assert.equal(calls.some(c => c.route.endsWith("/computer")), false);
  const second = await run({}, ["--agent-type", "agent", "--id", "test-task"]);
  assert.equal(second.state, "recording-api-ready");
  assert.equal(second.error, undefined);
  assert.equal(calls.filter(c => c.body?.action === "open").length, 1);
  assert.equal(calls.find(c => c.body?.action === "open").body.id, undefined);
});

test("preserve recovery work from interrupted receipts without a state or a Windows caller", async t => {
  const { filename, receipt, run, calls } = fixture(t);
  receipt.nodes[0] = { nodeId: "selected", platform: "darwin", terminals: [
    { originalId: "old", replacementId: "new", closed: true, shell: "zsh", cwd: "/tmp" }] };
  saveReceipt(filename, receipt);
  const node = await run();
  assert.equal(node.state, "connected-on-target");
  assert.equal(node.terminals[0].restored, true);
  assert.equal(node.error, undefined);
  assert.equal(calls.some(c => c.route.endsWith("/computer")), false);
});

test("a failed check stays unconfirmed and the retry uses the current task", async t => {
  let attempt = 0;
  const { run, calls } = fixture(t, () => {
    if (++attempt === 1) throw new Error("Manager HTTP 400");
    return { state: "ready" };
  });
  const failed = await run({ CODEX_SHELL: "1", CODEX_THREAD_ID: "first" });
  assert.equal(failed.state, "connected-on-target");
  assert.equal(failed.error, "Manager HTTP 400");
  const verified = await run({ CODEX_SHELL: "1", CODEX_THREAD_ID: "second" });
  assert.equal(verified.state, "recording-api-ready");
  assert.equal(verified.error, undefined);
  assert.deepEqual(calls.filter(c => c.route.endsWith("/computer")).map(c => c.body.id), ["first", "second"]);
});
