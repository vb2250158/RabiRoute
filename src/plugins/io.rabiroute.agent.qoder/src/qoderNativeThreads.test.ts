import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNodeQoderProbe } from "./qoderProbe.js";
import { createQoderNativeThreads, qoderNativeReceipt } from "./qoderNativeThreads.js";

test("Qoder Manager follows native transcript identity and exact owner receipt", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qoder-native-owner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "project-x");
  const ownerHome = path.join(root, ".qoder-cn");
  const transcripts = path.join(ownerHome, "projects", "original-project");
  fs.mkdirSync(workspace);
  fs.mkdirSync(transcripts, { recursive: true });
  const cliPath = path.join(root, "qoderclicn.exe");
  fs.writeFileSync(cliPath, "fixture");
  const id = "e9d54f06-95b5-4da7-9c4a-cbe52241c49d";
  const wrongId = "1dd36f06-4e45-4de7-a53a-3e156cc3926d";
  const row = (role: string, content: unknown[], sessionId = id, extra = {}) => ({ type: role, sessionId, cwd: workspace,
    message: { role, content }, ...extra });
  const rows = [row("user", [{ type: "text", text: "Original question" }]),
    row("assistant", [{ type: "text", text: "Foreign transcript line" }], wrongId),
    row("assistant", [{ type: "text", text: "Subagent line" }], id, { isSidechain: true }),
    row("user", [{ type: "tool_result", content: "hidden" }]),
    row("assistant", [{ type: "text", text: "Original result" }])];
  fs.writeFileSync(path.join(transcripts, `${id}.jsonl`), rows.map(value => JSON.stringify(value)).join("\n"));
  fs.writeFileSync(path.join(transcripts, `${wrongId}.jsonl`), JSON.stringify(rows[0]));
  const childFolder = path.join(transcripts, id, "subagents", "nested");
  fs.mkdirSync(childFolder, { recursive: true });
  fs.writeFileSync(path.join(childFolder, "agent-reviewer.jsonl"), [
    row("assistant", [{ type: "text", text: "Child transcript" }], id, { isSidechain: true }),
    row("assistant", [{ type: "text", text: "Wrong parent transcript" }], wrongId)
  ].map(value => JSON.stringify(value)).join("\n"));
  let cliProbes = 0;
  const probe = createNodeQoderProbe({ resolveCommand: () => { cliProbes++; return undefined; }, env: { QODERCN_CONFIG_DIR: ownerHome, QODERCN_CLI_BIN: cliPath }, homeDirectory: root });
  let called = 0;
  const operations = createQoderNativeThreads(new AbortController().signal, probe, async input => {
    ++called;
    assert.deepEqual({ variant: input.variant, home: input.home, workspace: input.workspace, sessionId: input.sessionId, cliPath: input.cliPath },
      { variant: "cn", home: ownerHome, workspace, sessionId: id, cliPath });
    assert.equal(input.prompt, "exact fixture prompt");
    await input.beforeWrite();
    return { code: 0, stderr: "", signal: null, stdout: JSON.stringify({ type: "result", subtype: "success", session_id: id, uuid: "receipt-native" }) };
  });
  const list = await operations["threads.list"]({ query: "original", allowedWorkspaces: [workspace], limit: 10, offset: 0 }) as { id: string; title: string }[];
  assert.equal(cliProbes, 0);
  assert.deepEqual(list.map(row => [row.id, row.title]), [[id, "Original question"]]);
  const newest = await operations["threads.history"]({ sessionId: id, limit: 1 }) as { direction: string; nextCursor?: string; entries: { record: { content: string } }[] };
  assert.equal(newest.direction, "older");
  assert.equal(newest.entries[0].record.content, "Original result");
  const older = await operations["threads.history"]({ sessionId: id, limit: 1, cursor: newest.nextCursor }) as typeof newest;
  assert.equal(older.entries[0].record.content, "Original question");
  const [child] = await operations["threads.members"]({ parentThreadId: id, allowedWorkspaces: [workspace], query: "", offset: 0, limit: 5 }) as { id: string; parentThreadId: string; readOnly: boolean }[];
  assert.equal(child.parentThreadId, id);
  assert.equal(child.readOnly, true);
  const childHistory = await operations["threads.history"]({ sessionId: child.id, limit: 10 }) as typeof newest;
  assert.deepEqual(childHistory.entries.map(item => item.record.content), ["Child transcript"]);
  await assert.rejects(async () => operations["threads.send"]({ threadId: child.id, prompt: "exact fixture prompt" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(async () => operations["threads.send"]({ threadId: id, prompt: "exact fixture prompt", cwd: root }), { code: "DELIVERY_NOT_SENT" });
  assert.equal(called, 0);
  const receipt = await operations["endpoint.execute"]({}, { nativeArgs: [{ target: { sessionId: id }, prompt: "exact fixture prompt",
    executionOptions: { cwd: workspace } }, undefined, () => {}] });
  assert.deepEqual(receipt, { threadId: id, action: "started", openedThread: false, acceptedBy: "qoder_cli_session", transport: "process", nativeReceiptId: "receipt-native" });
  assert.equal(called, 1);
  assert.throws(() => qoderNativeReceipt(JSON.stringify({ type: "result", subtype: "success", session_id: wrongId }), id), /原会话/);
});
