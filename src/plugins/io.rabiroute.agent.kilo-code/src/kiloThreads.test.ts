import assert from "node:assert/strict";
import test from "node:test";
import { createKiloThreads } from "./kiloThreads.js";

test("Agent Sessions uses the same Kilo Code owner for list, paged history and exact continuation", async () => {
  const threadId = "ses_owner";
  const cwd = "/workspace";
  const calls: unknown[] = [];
  const threads = createKiloThreads({
    async listSessions() {
      return { ok: true, records: [{ sessionId: threadId, name: "Owner", workspace: cwd, updatedAt: "", updatedAtMs: 0,
        createdMs: 0, status: "busy", projectId: "", projectName: "" }] };
    },
    async exportSession(id) {
      if (id !== threadId) return undefined;
      const message = (role: string, text: string, sessionID = threadId) => ({
        info: { sessionID, role, time: { created: 1000 } }, parts: [{ type: "text", text }]
      });
      return { info: { id, title: "Owner", directory: cwd }, messages: [message("user", "hello"),
        message("user", "exclude other owner", "ses_other"), message("assistant", "answer")] };
    },
    async notify(message, options) {
      calls.push({ message, options });
      return {} as Awaited<ReturnType<typeof import("./kiloCli.js").notifyKilo>>;
    }
  });
  const [listed] = await threads.list({ query: "owner", limit: 10, offset: 0, allowedWorkspaces: [cwd] });
  assert.equal(listed.id, threadId);
  assert.equal(listed.status, "running");
  assert.equal((await threads.read(listed.id)).cwd, cwd);
  const latest = await threads.history({ sessionId: listed.id, limit: 1 });
  assert.equal(latest.entries[0].record.content, "answer");
  const older = await threads.history({ sessionId: listed.id, cursor: latest.nextCursor, limit: 1 });
  assert.equal(older.entries[0].record.content, "hello");
  assert.ok(older.entries[0].sequence < latest.entries[0].sequence);
  await assert.rejects(threads.send({ threadId: "ses_other", cwd, prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(threads.send({ threadId, cwd: "/other", prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  assert.equal((await threads.send({ threadId, cwd, prompt: "continue" })).acceptedBy, "kilo_code_cli");
  assert.deepEqual(calls, [{ message: "continue", options: { sessionId: threadId, cwd } }]);
});
