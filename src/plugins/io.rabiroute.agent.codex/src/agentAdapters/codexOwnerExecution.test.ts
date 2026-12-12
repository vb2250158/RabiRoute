import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { agentDeliveryPromptHash } from "@rabiroute/host-api/agentRequests/store";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { executeEndpointOnOwner } from "./codexOwnerExecution.js";
import { CodexDesktopPromptNotSentError } from "../codexDesktopBridge.js";

test("Windows Desktop queue runs only when the original request selected queue", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-codex-delivery-mode-"));
  const previousHome = process.env.CODEX_HOME;
  const previousState = process.env.CODEX_SQLITE_HOME;
  process.env.CODEX_HOME = root;
  process.env.CODEX_SQLITE_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
    if (previousState === undefined) delete process.env.CODEX_SQLITE_HOME;
    else process.env.CODEX_SQLITE_HOME = previousState;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const sessionId = "fixture-task";
  const rollout = path.join(root, "rollout.jsonl");
  const database = new DatabaseSync(path.join(root, "state_1.sqlite"));
  database.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, rollout_path TEXT,
    updated_at INTEGER, updated_at_ms INTEGER, recency_at INTEGER, recency_at_ms INTEGER,
    archived INTEGER, first_user_message TEXT)`);
  database.prepare("INSERT INTO threads VALUES (?, '', ?, ?, 1, 1000, 1, 1000, 0, '')").run(sessionId, root, rollout);
  database.close();

  const deliveryId = "019f0000-0000-7000-8000-000000000058";
  const prompt = `## 消息源\n- 投递 ID：${deliveryId}\n\n## 消息内容\nfixture`;
  const delivery: NativeOwnerDelivery = {
    deliveryId, prompt, promptHash: agentDeliveryPromptHash(prompt), generation: "fixture",
    executionOptionsHash: "fixture", executionOptions: { cwd: root },
    target: { kind: "local", managerInstanceId: "fixture", agentId: "local:codex", provider: "codex", sessionId, authorizationIncarnation: "fixture" }
  };
  const selected: string[] = [];
  let queueAttempts = 0;
  const transport = {
    ipcReady: async () => false,
    sendCodex: async () => { throw new CodexDesktopPromptNotSentError(new Error("fixture owner is still loading")); },
    selectTransport: (value: string) => { selected.push(value); }
  };
  const queue = {
    platform: "win32" as const,
    prepare: async () => {
      queueAttempts++;
      return async (authorize: () => void | Promise<void>) => {
        await authorize();
        fs.writeFileSync(rollout, [
          { type: "session_meta", payload: { id: sessionId } },
          { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } }
        ].map(row => JSON.stringify(row)).join("\n") + "\n");
      };
    },
    wait: async () => assert.fail("The queued message already has its exact receipt")
  };
  for (const mode of [undefined, "steer"] as const) {
    const request = { ...delivery, executionOptions: { cwd: root, codexDeliveryMode: mode } };
    await assert.rejects(executeEndpointOnOwner(request, {}, () => {}, transport, queue),
      error => error instanceof EndpointDeliveryNotSentError && /fixture owner is still loading/.test(error.message));
  }
  assert.equal(queueAttempts, 0);
  assert.deepEqual(selected.splice(0), ["desktop-ipc", "desktop-ipc"]);

  const request = { ...delivery, executionOptions: { cwd: root, codexDeliveryMode: "queue" as const } };
  assert.deepEqual(await executeEndpointOnOwner(request, {}, () => {}, transport, queue),
    { threadId: sessionId, action: "started", transport: "desktop-queue" });
  assert.equal(queueAttempts, 1);
  assert.deepEqual(selected, ["desktop-queue"]);
});
