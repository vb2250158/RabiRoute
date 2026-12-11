import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGooseThreadExport } from "./gooseNativeThreads.js";

test("goose exports the exact original session in native conversation order", () => {
  const exported = JSON.stringify({
    id: "20260918_9", name: "Native goose chat", working_dir: "C:/workspace", archived_at: "2026-09-20",
    conversation: { messages: [
      { role: "user", created: 1773188000000, content: [{ type: "text", text: "test question" }] },
      { role: "assistant", metadata: { userVisible: false }, content: [{ type: "text", text: "invisible" }] },
      { role: "assistant", content: [{ type: "toolRequest", id: "internal" }, { type: "text", text: "native reply" }] }
    ] }
  });
  const history = parseGooseThreadExport(exported, "20260918_9");
  assert.equal(history.summary.cwd, "C:/workspace");
  assert.equal(history.summary.archived, true);
  assert.deepEqual(history.entries.map(row => [row.sequence, row.record.content]), [[1, "test question"], [3, "native reply"]]);
  assert.throws(() => parseGooseThreadExport(exported, "20260918_8"), /different session/);
});
