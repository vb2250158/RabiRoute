import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CodexHookContextReadReply, CodexHookContextWorkerReply } from "./codexHookContextRead.js";
import { managerHookContextWorkerPool, managerHookRoleWorkerPool, managerMemoryCatalogWorkerPool } from "./managerReadWorkerPool.js";
import { readRoleMemoryCatalogsInWorker } from "../roleKnowledge.js";
import { setPlanHistoryCommitment } from "../planHistoryShards.js";
import { readCodexHookContextInputAsync, readCodexHookPlanCatalog } from "./codexHookContextRead.js";
import { readCodexHookContextWithWorkers } from "./codexHookContextWorkers.js";

test("Hook context consumes the current shared physical catalog without rereading memory bodies", async t => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hook-shared-memory-"));
  const root = path.join(fixtureRoot, "Demo");
  t.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
  const directory = path.join(root, "memory", "recent");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "memory-demo.json"), JSON.stringify({ id: "memory-demo", title: "Needle",
    focus: "Needle", content: "Physical source", keywords: ["Needle"],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
  const memories = await readRoleMemoryCatalogsInWorker(root);
  const read = fs.promises.readFile;
  let memoryReads = 0;
  fs.promises.readFile = (async (...args: Parameters<typeof read>) => {
    if (String(args[0]).includes(`${path.sep}memory${path.sep}`)) memoryReads++;
    return Reflect.apply(read, fs.promises, args);
  }) as typeof read;
  t.after(() => { fs.promises.readFile = read; });
  const input = { kind: "knowledge" as const, trigger: {
    kind: "preview" as const, source: "codex_hook" as const, roleId: "Demo", roleDir: root, signalText: "Needle"
  }, memories };
  const result = await readCodexHookContextInputAsync(input);
  assert.equal(result.kind === "knowledge" && result.resolution.knowledge.requiredReadItems[0]?.id, "memory-demo");
  assert.equal(memoryReads, 0);
  await assert.rejects(readCodexHookContextInputAsync({ ...input, memories: { ...memories, roleDir: path.join(root, "Other") } }), /another persona/);
});

test("Hook plan catalog reuses unchanged bodies and observes replacement, deletion and recovery", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hook-plan-catalog-"));
  const roleDir = path.join(root, "DemoPersona");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const timestamp = "2026-01-01T00:00:00Z";
  const record = (id: string, title: string) => JSON.stringify({ id, title, status: "分析中", updatedAt: timestamp });
  const fixture = (bucket: string, id: string, contents: string) => {
    const directory = path.join(roleDir, "plans", bucket, id);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, "plan.json");
    fs.writeFileSync(file, contents);
    return file;
  };
  const changed = fixture("active", "changed", record("changed", "Before"));
  const deleted = fixture("active", "deleted", record("deleted", "Deleted"));
  const damaged = fixture("active", "damaged", "{");
  fixture("archive", "archived", record("archived", "Archived"));
  const read = fs.promises.readFile;
  const bodyReads: string[] = [];
  t.mock.method(fs.promises, "readFile", (...args: Parameters<typeof read>) => {
    const file = String(args[0]);
    if (path.basename(file) === "plan.json") bodyReads.push(file);
    return read(...args);
  });

  const initial = await readCodexHookPlanCatalog(roleDir, false);
  assert.deepEqual(initial.plans.map(plan => plan.id), ["changed", "deleted"]);
  initial.plans[0].title = "Caller-local change";
  bodyReads.length = 0;
  const warm = await readCodexHookPlanCatalog(roleDir, false);
  assert.equal(warm.plans[0].title, "Before");
  assert.deepEqual([...new Set(bodyReads)], [damaged]);

  const stat = fs.statSync(changed);
  const replacement = changed + ".tmp";
  fs.writeFileSync(replacement, record("changed", "After!"));
  fs.utimesSync(replacement, stat.atime, stat.mtime);
  fs.renameSync(replacement, changed);
  fs.unlinkSync(deleted);
  fs.writeFileSync(damaged, record("damaged", "Repaired"));
  bodyReads.length = 0;
  const updated = await readCodexHookPlanCatalog(roleDir, false);
  assert.deepEqual(updated.plans.map(plan => plan.title), ["After!", "Repaired"]);
  assert.deepEqual(bodyReads.sort(), [changed, damaged].sort());
  bodyReads.length = 0;
  await readCodexHookPlanCatalog(roleDir, false);
  assert.deepEqual(bodyReads, []);
});

test("Hook plan catalog revalidates history when the cached plan body is unchanged", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hook-plan-history-"));
  const roleDir = path.join(root, "DemoPersona");
  const directory = path.join(roleDir, "plans", "active", "audited");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(directory, { recursive: true });
  const history = Buffer.from('{"fixture":true}\n');
  const historyFile = path.join(directory, "history.jsonl");
  const planFile = path.join(directory, "plan.json");
  fs.writeFileSync(historyFile, history);
  fs.writeFileSync(planFile, JSON.stringify(setPlanHistoryCommitment({ id: "audited", title: "Audited", status: "分析中" },
    new Map([["history.jsonl", history]]))));
  const read = fs.promises.readFile;
  let bodyReads = 0;
  t.mock.method(fs.promises, "readFile", (...args: Parameters<typeof read>) => {
    if (String(args[0]) === planFile) bodyReads++;
    return read(...args);
  });
  const list = async () => (await readCodexHookPlanCatalog(roleDir, false)).plans.map(plan => plan.id);
  assert.deepEqual(await list(), ["audited"]);
  assert.equal(bodyReads, 1);
  assert.deepEqual(await list(), ["audited"]);
  assert.equal(bodyReads, 1);

  fs.writeFileSync(historyFile, '{"fixture":null}\n');
  assert.deepEqual(await list(), []);
  assert.equal(bodyReads, 1);
  fs.writeFileSync(historyFile, history);
  assert.deepEqual(await list(), ["audited"]);
  assert.equal(bodyReads, 2);
});

test("physical hook worker reads current role source and storage knowledge without a published catalog", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hook-context-worker-"));
  const roleDir = path.join(root, "DemoPersona");
  fs.mkdirSync(path.join(roleDir, "memory", "recent"), { recursive: true });
  const personaPath = path.join(roleDir, "persona.md");
  fs.writeFileSync(personaPath, "Current demo persona");
  const timestamp = new Date().toISOString();
  fs.writeFileSync(path.join(roleDir, "memory", "recent", "memory-demo.json"), JSON.stringify({
    id: "memory-demo", title: "worker recall", focus: "worker recall", content: "fresh physical evidence",
    createdAt: timestamp, updatedAt: timestamp, keywords: ["worker recall"]
  }));
  try {
    const readSource = () => managerHookRoleWorkerPool.queryHookRoleSource({ kind: "role_source", rolesRoot: root, roleId: "DemoPersona" });
    const source = await readSource();
    assert.equal(source.kind, "role_source");
    if (source.kind !== "role_source") throw new Error("Unexpected worker reply");
    assert.equal(source.source.persona, "Current demo persona");
    fs.writeFileSync(personaPath, "Updated demo persona");
    const parallel = await Promise.all(Array.from({ length: 96 }, readSource));
    assert.ok(parallel.every(reply => reply.kind === "role_source" && reply.source.persona === "Updated demo persona"));
    assert.ok(parallel.every(reply => reply === parallel[0]), "overlapping subscribers share one worker reply");
    const knowledge = await managerHookContextWorkerPool.run<CodexHookContextReadReply>({
      type: "codex_hook_context_read", input: { kind: "knowledge", trigger: {
        kind: "user_prompt", source: "codex_hook", roleId: "DemoPersona", roleDir, signalText: "worker recall"
      } }
    });
    assert.equal(knowledge.kind, "knowledge");
    if (knowledge.kind !== "knowledge") throw new Error("Unexpected worker reply");
    assert.ok(knowledge.resolution.knowledge.requiredReadItems.some(item => item.id === "memory-demo"));
    assert.equal(knowledge.resolution.policy.touchViewedAt, true);
    const match = (sessionId: string, signalText: string) => readCodexHookContextWithWorkers({ kind: "knowledge", trigger: {
      kind: "user_prompt", source: "codex_hook", roleId: "DemoPersona", roleDir, signalText, sessionId
    } });
    const [matched, unrelated] = await Promise.all([match("one", "worker recall"), match("two", "unrelated request")]);
    assert.equal(matched.kind === "knowledge" && matched.resolution.knowledge.requiredReadItems[0]?.id, "memory-demo");
    assert.equal(unrelated.kind === "knowledge" && unrelated.resolution.knowledge.requiredReadItems.length, 0);
    const badRole = "InvalidStorage";
    fs.mkdirSync(path.join(root, ".role-state", "locks", `${badRole}.lock`));
    assert.deepEqual(await managerHookContextWorkerPool.run<CodexHookContextWorkerReply>({
      type: "codex_hook_context_read", input: { kind: "role_source", rolesRoot: root, roleId: badRole }
    }), { kind: "role_storage_failure", code: "ROLE_STORAGE_UNAVAILABLE" });
    fs.writeFileSync(path.join(roleDir, "roleMetadata.json"), JSON.stringify({ schemaVersion: 1, revision: 1, archivedAt: timestamp }));
    await assert.rejects(readSource, /归档|无法读取/);
    await assert.rejects(() => managerHookContextWorkerPool.run({
      type: "codex_hook_context_read", input: { kind: "knowledge", trigger: {
        kind: "user_prompt", source: "codex_hook", roleId: "DemoPersona", roleDir, signalText: "worker recall"
      } }
    }), /归档|无法读取/);
  } finally {
    await Promise.all([managerHookContextWorkerPool.stop(), managerHookRoleWorkerPool.stop(), managerMemoryCatalogWorkerPool.stop()]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
