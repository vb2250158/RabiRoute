import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createGeminiNativeThreadOperations, listGeminiNativeThreads, listGeminiNativeThreadsAsync, readGeminiNativeMessages } from "./geminiNativeThreads.js";
import { planGeminiDelivery } from "./geminiCli.js";

test("Gemini CLI exposes native visible messages after a rewind and resumes their exact session", async testContext => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-gemini-native-"));
  testContext.after(() => fs.rm(home, { recursive: true, force: true }));
  const cwd = path.join(home, "workspace");
  const slug = path.join(home, "tmp", "workspace");
  const chats = path.join(slug, "chats");
  const id = "123e4567-e89b-12d3-a456-426614174000";
  await fs.mkdir(chats, { recursive: true });
  await fs.writeFile(path.join(slug, ".project_root"), cwd);
  await fs.writeFile(path.join(chats, "session-example.jsonl"), [
    { sessionId: id, summary: "Native thread" },
    { id: "a", type: "user", content: [{ text: "hello" }] },
    { id: "b", type: "gemini", content: "rewound" },
    { $rewindTo: "b" },
    { id: "c", type: "gemini", content: "initial" },
    { $patch: { id: "c", content: [{ text: "changed" }] } },
    { id: "d", type: "info", content: "internal" }
  ].map(value => JSON.stringify(value)).join("\n"));
  const [thread] = listGeminiNativeThreads(home);
  assert.equal(thread.summary.cwd, cwd);
  assert.equal(thread.summary.title, "Native thread");
  assert.deepEqual((await readGeminiNativeMessages(thread)).map(row => [row.sequence, row.record.role, row.record.content]), [[1, "user", "hello"], [3, "assistant", "changed"]]);
  const plan = planGeminiDelivery("continue", "prompt.txt", { kind: "command", command: "gemini" }, { sessionId: id, workspace: cwd });
  assert.equal(plan.cwd, cwd);
  assert.equal(plan.mode, "resume");
  assert.ok(plan.args.includes(id));
  assert.ok(!plan.args.includes("--session-id"));
});

test("async discovery keeps native ordering, marker precedence, JSONL headers and conflicting identities", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-session-scan-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const home = path.join(base, ".gemini");
  await fs.mkdir(home);
  t.mock.method(os, "homedir", () => base);
  const project = path.join(home, "fixture");
  const id = "98765432-0101-4555-ba99-aaaaaaaaaa01", duplicate = "abcdabcd-0101-4333-b654-bbbbbbbbbb02";
  await fs.writeFile(path.join(home, "projects.json"), JSON.stringify({ projects: { [project]: "fixture" } }));
  for (const slug of ["fixture", "marked"]) {
    const dir = path.join(home, "tmp", slug, "chats");
    await fs.mkdir(dir, { recursive: true });
    if (slug === "marked") await fs.writeFile(path.join(dir, "../.project_root"), " " + home + "\n");
    const header = JSON.stringify({ sessionId: duplicate, summary: "文".repeat(9000), startTime: "2026-03-01" });
    await fs.writeFile(path.join(dir, "first.jsonl"), "\n \r\n" + header + "\r\nnot another header");
    await fs.writeFile(path.join(dir, "ignored.jsonl"), JSON.stringify({ sessionId: id, kind: "subagent" }));
    await fs.writeFile(path.join(dir, "partial.json"), "{");
  }
  const sole = path.join(home, "tmp/fixture/chats/second.json");
  await fs.writeFile(sole, JSON.stringify({ sessionId: id, messages: [{ type: "user", content: "first message" }] }));
  const expected = listGeminiNativeThreads(home);
  assert.equal(expected.length, 3);
  assert.equal(expected.find(row => row.summary.id === id)?.summary.cwd, project);
  assert.ok(expected.some(row => row.summary.cwd === home));
  assert.deepEqual(await listGeminiNativeThreadsAsync(home), expected);
  assert.deepEqual(await listGeminiNativeThreadsAsync(path.join(home, "missing")), []);
  const operations = createGeminiNativeThreadOperations(() => true);
  const query = { query: "", allowedWorkspaces: [], offset: 0, limit: 10 };
  const single = expected.find(row => row.summary.id === id)!.summary;
  assert.deepEqual(await operations["threads.list"](query), [single]);
  assert.deepEqual(await operations["threads.list"]({ ...query, allowedWorkspaces: [home] }), []);
  assert.equal(await operations["threads.read"]({ threadId: duplicate }), undefined);
  assert.deepEqual(await operations["threads.read"]({ threadId: id }), single);
  await assert.rejects(async () => operations["threads.history"]({ sessionId: duplicate }), { statusCode: 404 });
  const signal = AbortSignal.abort();
  await assert.rejects(listGeminiNativeThreadsAsync(home, signal), { name: "AbortError" });
  const pending = new AbortController();
  const listing = listGeminiNativeThreadsAsync(home, pending.signal);
  pending.abort();
  await assert.rejects(listing, { name: "AbortError" });
});
