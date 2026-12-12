import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { queryMessageHistory, stopMessageHistorySearch } from "./messageHistorySearchService.js";
import { managerMessageIndexWorkerPool, managerMessageSearchWorkerPool, ManagerReadWorkerError } from "./managerReadWorkerPool.js";
import type { ManagerReadWorkerTask } from "./managerReadWorkerTasks.js";
import { installDataMutationAuditSink, type RecordedDataMutationAudit } from "../observability/dataMutationAudit.js";
import { publishMessageHistoryChange } from "../messageHistoryChanges.js";
import { appendMessageContextToDir, messageContextArchiveIndexPath, messageContextCurrentPath } from "../messageContextStore.js";
import { probeMessageHistoryIndex, refreshMessageHistoryIndex } from "../messageHistorySearchIndex.js";
import { messageHistoryAppendProof } from "../messageHistorySourceVersion.js";

test('browsing cursor conflicts cross the worker boundary without rebuilding a healthy index', async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  let builds = 0, code = 'MESSAGE_HISTORY_CURSOR_EXPIRED';
  t.mock.method(managerMessageSearchWorkerPool,'run',async()=>{throw new ManagerReadWorkerError(code,'worker_failed');});
  t.mock.method(managerMessageIndexWorkerPool,'run',async()=>{builds++;return {};});
  for(const [value,statusCode] of [['MESSAGE_HISTORY_CURSOR_EXPIRED',409],['MESSAGE_HISTORY_CURSOR_INVALID',400]] as const) {
    code=value;
    await assert.rejects(queryMessageHistory('synthetic-channel-cursor',{limit:10,page:{cursor:'original'}},{signal:new AbortController().signal}),
      (error:unknown)=>(error as {statusCode?:number}).statusCode===statusCode&&(error as Error).message===value);
  }
  await setImmediate(); assert.equal(builds,0);
});

test("a timed-out background build resumes without another user query and stop cancels retries", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => { throw new Error("MESSAGE_HISTORY_INDEX_NOT_READY"); });
  t.mock.method(managerMessageIndexWorkerPool, "run", async (_task: unknown, options: { onStarted?: (queueMs: number) => void }) => {
    options?.onStarted?.(1000);
    attempts++;
    throw new ManagerReadWorkerError("synthetic indexing deadline", "timeout");
  });
  await assert.rejects(queryMessageHistory("synthetic-role", { limit: 10 }, { signal: new AbortController().signal }), /NOT_READY/);
  await setImmediate(); assert.equal(attempts, 1);
  t.mock.timers.tick(2_000); await setImmediate(); assert.equal(attempts, 2);
  stopMessageHistorySearch();
  t.mock.timers.tick(60_000); await setImmediate(); assert.equal(attempts, 2);
});

test("successful catch-up yields after eight passes without failure backoff", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let builds = 0;
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => { throw new Error("MESSAGE_HISTORY_INDEX_NOT_READY"); });
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => {
    await setImmediate(); builds++;
    if (builds <= 8) publishMessageHistoryChange("synthetic-continuous-catchup");
    return {};
  });
  await assert.rejects(queryMessageHistory("synthetic-continuous-catchup", { limit: 10 }, { signal: new AbortController().signal }), /NOT_READY/);
  for (let i = 0; i < 12; i++) await setImmediate();
  assert.equal(builds, 8);
  t.mock.timers.tick(0); await setImmediate(); await setImmediate();
  assert.equal(builds, 9);
});

test("source changes on the last catch-up pass retry promptly without failure backoff", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let builds = 0;
  const role = "synthetic-last-pass-source-change";
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => { throw new Error("MESSAGE_HISTORY_INDEX_NOT_READY"); });
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => {
    await setImmediate(); builds++;
    if (builds < 8) publishMessageHistoryChange(role);
    if (builds === 8) throw new Error("MESSAGE_HISTORY_INDEX_LAGGING: source changed during capture");
    return {};
  });
  await assert.rejects(queryMessageHistory(role, { limit: 10 }, { signal: new AbortController().signal }), /NOT_READY/);
  for (let i = 0; i < 12; i++) await setImmediate();
  assert.equal(builds, 8);
  t.mock.timers.tick(24); await setImmediate(); assert.equal(builds, 8);
  t.mock.timers.tick(1); await setImmediate(); await setImmediate(); assert.equal(builds, 9);
  stopMessageHistorySearch(); t.mock.timers.tick(60_000); await setImmediate(); assert.equal(builds, 9);
});

test("visibility retries keep the first target while newer commits arrive", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  const target = { guards: { current: "initial" } };
  let calls = 0;
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => ({}));
  t.mock.method(managerMessageSearchWorkerPool, "run", async (task: ManagerReadWorkerTask) => {
    assert.equal(task.type, "message_history_search"); if (task.type !== "message_history_search") return;
    calls++;
    if (calls > 1) assert.equal(task.target, target);
    if (calls < 3) return { ready: false, reason: "MESSAGE_HISTORY_INDEX_LAGGING", target: calls === 1 ? target : { guards: { current: "newer" } } };
    return { ready: true, result: { entries: [], coverage: { indexVersion: "index", sourceVersion: "target", indexedAt: "now", sourceSnapshotIndexed: true },
      metrics: { strategy: "ordered", candidates: 0, elapsedMs: 1 } } };
  });
  const result = await queryMessageHistory("synthetic-frozen-target", { limit: 10 }, { signal: new AbortController().signal });
  assert.equal(result.coverage.sourceVersion, "target"); assert.equal(calls, 3);
});

test("an in-flight build wakes visibility without redundant probes or another indexing pass", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  let resolveBuild!: (value: unknown) => void;
  let builds = 0; let probes = 0;
  t.mock.method(managerMessageIndexWorkerPool, "run", () => { builds++; return new Promise(resolve => { resolveBuild = resolve; }); });
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => ++probes < 2
    ? { ready: false, reason: "MESSAGE_HISTORY_INDEX_LAGGING", target: { guards: { current: "target" } } }
    : { ready: true, result: { entries: [], coverage: { indexVersion: "index", sourceVersion: "target", indexedAt: "now", sourceSnapshotIndexed: true },
      metrics: { strategy: "ordered", candidates: 0, elapsedMs: 1 } } });
  const query = queryMessageHistory("synthetic-coalesced-probes", { limit: 10 }, { signal: new AbortController().signal });
  await setImmediate(); assert.equal(probes, 1);
  resolveBuild({}); await query;
  assert.equal(probes, 2); assert.equal(builds, 1);
});

test("a target that does not become visible stops waiting within the source barrier", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  const acquisitionMs = 250;
  let now = 0;
  let visibilityBegan = 0;
  let calls = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => ({}));
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => {
    // Source acquisition precedes the visibility budget; later probes consume it.
    now += 250;
    if (++calls === 1) visibilityBegan = now;
    return { ready: false, reason: "MESSAGE_HISTORY_INDEX_LAGGING", target: { guards: { current: String(calls) } } };
  });
  const began = performance.now();
  await assert.rejects(queryMessageHistory("synthetic-lag-budget", { limit: 10 }, { signal: new AbortController().signal }),
    error => error instanceof ManagerReadWorkerError && error.code === "busy" && error.message === "MESSAGE_HISTORY_INDEX_LAGGING");
  assert.equal(visibilityBegan - began, acquisitionMs);
  assert.equal(performance.now() - visibilityBegan, 1500);
  assert.equal(performance.now() - began, acquisitionMs + 1500);
  assert.ok(calls > 1);
});

test("completed searches leave known roles idle while an owner commit still wakes its index", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  t.mock.timers.enable({ apis: ["setInterval"] });
  let builds = 0;
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => { builds++; return {}; });
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => ({ ready: true, result: { entries: [],
    coverage: { indexVersion: "index", sourceVersion: "source", indexedAt: "now", sourceSnapshotIndexed: true },
    metrics: { strategy: "ordered", candidates: 0, elapsedMs: 1 } } }));
  const role = "synthetic-completed-search";
  await queryMessageHistory(role, { limit: 10 }, { signal: new AbortController().signal });
  assert.equal(builds, 0);
  t.mock.timers.tick(180_000); await setImmediate(); assert.equal(builds, 0);
  publishMessageHistoryChange(role); await setImmediate(); assert.equal(builds, 1);
  stopMessageHistorySearch(); t.mock.timers.tick(120_000); await setImmediate(); assert.equal(builds, 1);
});

test("a separate writer is recovered by the next search using real source and index files", async t => {
  stopMessageHistorySearch();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "message-search-external-writer-"));
  const role = path.join(root, "role");
  const indexPath = path.join(root, "search.sqlite");
  t.after(() => {
    stopMessageHistorySearch();
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("message-search-external-writer-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const item = { id: "own", adapter: "synthetic", channel: "synthetic", kind: "group", direction: "inbound" as const, status: "accepted" as const,
    sender: "Sender", target: "Room", messageId: "initial", conversationKey: "room", time: 1000, text: "own commit" };
  const catalog = messageContextArchiveIndexPath(role);
  fs.mkdirSync(path.dirname(catalog), { recursive: true });
  fs.writeFileSync(catalog, JSON.stringify({ schemaVersion: 1, nextSequence: 1, archives: [], legacyImportedAt: new Date().toISOString() }));
  appendMessageContextToDir(role, item, { archiveCheck: false });
  assert.ok(messageHistoryAppendProof(role)?.commits.length);
  refreshMessageHistoryIndex(role, indexPath);
  let builds = 0;
  t.mock.method(managerMessageIndexWorkerPool, "run", async (task: ManagerReadWorkerTask) => {
    assert.equal(task.type, "message_history_index");
    builds++;
    return refreshMessageHistoryIndex(task.roleDir, task.indexPath);
  });
  t.mock.method(managerMessageSearchWorkerPool, "run", async (task: ManagerReadWorkerTask) => {
    assert.equal(task.type, "message_history_search");
    return probeMessageHistoryIndex(task.roleDir, task.query, task.indexPath,
      { target: task.target, proof: task.proof, ownerTarget: task.ownerTarget, visibilityDeadlineAt: task.visibilityDeadlineAt });
  });
  const search = (query?: string) => queryMessageHistory(role, { limit: 10, query },
    { signal: AbortSignal.timeout(15_000), deadlineAt: performance.now() + 15_000, indexPath });
  assert.equal((await search()).entries.length, 1);
  const external = { ...item, schemaVersion: 1, id: "external", messageId: "external", sequence: 2, time: 1001,
    recordedAt: new Date(1_001_000).toISOString(), text: "external source needle" };
  const appendFromAnotherProcess = (record: typeof external) => {
    const writer = spawnSync(process.execPath, ["-e", "const fs=require('node:fs'); fs.appendFileSync(process.argv[1],fs.readFileSync(0));",
      messageContextCurrentPath(role)], { input: JSON.stringify(record) + "\n", encoding: "utf8" });
    assert.equal(writer.status, 0, writer.stderr);
  };
  appendFromAnotherProcess(external);
  await setImmediate();
  assert.equal(builds, 0, "External writes do not trigger an idle reconcile job");
  const result = await search("external source needle");
  assert.deepEqual(result.entries.map(row => row.id), ["external"]);
  assert.equal(builds, 1);
  stopMessageHistorySearch();
  appendFromAnotherProcess({ ...external, id: "external-after-stop", messageId: "external-after-stop",
    sequence: 3, time: 1002, recordedAt: new Date(1_002_000).toISOString(), text: "offline append needle" });
  publishMessageHistoryChange(role);
  await setImmediate();
  assert.equal(builds, 1, "The previous subscription does not handle notifications after stop");
  const afterReconnect = await search("needle");
  assert.deepEqual(afterReconnect.entries.map(row => row.id).sort(), ["external", "external-after-stop"]);
  assert.equal(builds, 2, "The new subscription recovers exactly one missed append pass");
});

function holdIndexTasks(t: test.TestContext) {
  stopMessageHistorySearch();
  const jobs: { directory: string; start(): void; finish(): void }[] = [];
  t.mock.method(managerMessageIndexWorkerPool, "run", (
    task: { roleDir: string }, options?: { onStarted?: (queueMs: number) => void }
  ) => new Promise(resolve => jobs.push({ directory: task.roleDir,
    start: () => options?.onStarted?.(1000), finish: () => resolve({}) })));
  t.after(() => { stopMessageHistorySearch(); for (const job of jobs) job.finish(); });
  return jobs;
}

const emptyProbe = { ready: true, result: { entries: [], coverage: { indexVersion: "index", sourceVersion: "source",
  indexedAt: "now", sourceSnapshotIndexed: true }, metrics: { strategy: "ordered", candidates: 0, elapsedMs: 1 } } };

function searchFixtureRole(directory: string) {
  return queryMessageHistory(directory, { limit: 10 }, { signal: new AbortController().signal });
}

test("a queued index pass absorbs writes before it starts and repeats for writes after startup", async t => {
  const jobs = holdIndexTasks(t);
  const role = "synthetic-queued-index";
  let ready = false;
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => ready ? emptyProbe
    : { ready: false, reason: "MESSAGE_HISTORY_INDEX_LAGGING", target: { guards: { current: "target" } } });
  const query = searchFixtureRole(role);
  await setImmediate();
  assert.equal(jobs.length, 1);
  publishMessageHistoryChange(role);
  jobs[0].start();
  ready = true;
  jobs[0].finish();
  await query;
  assert.equal(jobs.length, 1);

  publishMessageHistoryChange(role);
  jobs[1].start();
  publishMessageHistoryChange(role);
  jobs[1].finish();
  await setImmediate();
  assert.equal(jobs.length, 3);
});

test("owner events wake only the matching known roles", async t => {
  const jobs = holdIndexTasks(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => emptyProbe);
  const roles = ["first", "second", "third", "new"].map(role => path.resolve(`synthetic-notification-${role}`));
  for (const role of roles.slice(0, 3)) await searchFixtureRole(role);
  t.mock.timers.tick(180_000);
  assert.equal(jobs.length, 0);
  publishMessageHistoryChange(roles[3]);
  assert.equal(jobs.length, 0);
  publishMessageHistoryChange(roles[1]);
  publishMessageHistoryChange(roles[2]);
  assert.deepEqual(jobs.map(job => job.directory), roles.slice(1, 3));
  for (const job of jobs) job.finish();
  await setImmediate();
  t.mock.timers.tick(180_000);
  assert.equal(jobs.length, 2);
});

test("stopping the service drops pending changes and a restarted service receives its own events", async t => {
  const jobs = holdIndexTasks(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => emptyProbe);
  const first = path.resolve("synthetic-reconcile-stop-first");
  const next = path.resolve("synthetic-reconcile-stop-next");
  await searchFixtureRole(first);
  await searchFixtureRole(next);
  publishMessageHistoryChange(first);
  assert.deepEqual(jobs.map(job => job.directory), [first]);
  jobs[0].start();
  publishMessageHistoryChange(first);
  stopMessageHistorySearch();
  await searchFixtureRole(next);
  t.mock.timers.tick(60_000);
  assert.equal(jobs.length, 1);
  jobs[0].finish();
  await setImmediate();
  assert.equal(jobs.length, 1);
  publishMessageHistoryChange(first);
  assert.equal(jobs.length, 1);
  publishMessageHistoryChange(next);
  assert.deepEqual(jobs.map(job => job.directory), [first, next]);
});

test("a stopped service does not publish a late search result after the same role reconnects", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  let releaseOld!: () => void;
  const oldProbe = new Promise<typeof emptyProbe>(resolve => { releaseOld = () => resolve(emptyProbe); });
  let probes = 0;
  t.mock.method(managerMessageSearchWorkerPool, "run", async () => ++probes === 1 ? oldProbe : emptyProbe);
  const role = path.resolve("synthetic-reconnected-search");
  const beforeRestart = searchFixtureRole(role);
  const stopped = assert.rejects(beforeRestart, /SEARCH_BUSY: search service stopped/);
  assert.equal(probes, 1);
  stopMessageHistorySearch();
  const afterRestart = searchFixtureRole(role);
  releaseOld();
  await afterRestart;
  await stopped;
  assert.equal(probes, 2);
});

test("the visibility stage cannot reset the original request deadline", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  let now = 0;
  const budgets: number[] = [];
  t.mock.method(performance, "now", () => now);
  t.mock.method(managerMessageIndexWorkerPool, "run", async () => ({}));
  t.mock.method(managerMessageSearchWorkerPool, "run", async (_task: ManagerReadWorkerTask, options: { timeoutMs: number }) => {
    budgets.push(options.timeoutMs);
    now += 20;
    return { ready: false, reason: "MESSAGE_HISTORY_INDEX_LAGGING", target: { guards: { current: "target" } } };
  });
  await assert.rejects(queryMessageHistory("synthetic-shared-deadline", { limit: 10 },
    { signal: new AbortController().signal, deadlineAt: 80 }), /LAGGING|DEADLINE/);
  assert.deepEqual(budgets, [80, 60, 40, 20]);
  assert.equal(now, 80);
});

test("query traces correlate request stages without recording search text or message bodies", async t => {
  stopMessageHistorySearch(); t.after(stopMessageHistorySearch);
  const records: RecordedDataMutationAudit[] = [];
  const uninstall = installDataMutationAuditSink(record => { if (record.group === "message-search") records.push(record); });
  t.after(uninstall);
  t.mock.method(managerMessageSearchWorkerPool, "run", async (_task: unknown, options: { onStarted?: (ms: number) => void }) => {
    options.onStarted?.(12);
    return { ready: true, result: { entries: [{ text: "private-message-marker" }],
      coverage: { indexVersion: "index", sourceVersion: "source", indexedAt: "now", sourceSnapshotIndexed: true },
      metrics: { strategy: "ordered", candidates: 3, elapsedMs: 5, snapshotMs: 1, projectionMs: 1, candidateMs: 3 } } };
  });
  await queryMessageHistory("synthetic-private-marker", { limit: 10, query: "private-query-marker" },
    { signal: new AbortController().signal, requestId: "synthetic-request" });
  assert.equal(records.length, 1); assert.equal(records[0].requestId, "synthetic-request");
  assert.equal(records[0].changes?.find(change => change.field === "queueMs")?.to, 12);
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("private-message-marker"), false);
  assert.equal(serialized.includes("private-query-marker"), false);
  assert.equal(serialized.includes("synthetic-private-marker"), false);
});

test("independent visibility waits share the index without a sixteen-caller admission gate",async t=>{
 stopMessageHistorySearch();t.after(stopMessageHistorySearch);let built=false,finish!:(value:unknown)=>void;
 t.mock.method(managerMessageIndexWorkerPool,"run",()=>built?Promise.resolve({}):new Promise(resolve=>{finish=resolve;}));
 t.mock.method(managerMessageSearchWorkerPool,"run",async()=>built?{ready:true,result:{entries:[],coverage:{indexVersion:"index",sourceVersion:"target",indexedAt:"now",sourceSnapshotIndexed:true},metrics:{strategy:"ordered",candidates:0,elapsedMs:1}}}:{ready:false,reason:"MESSAGE_HISTORY_INDEX_LAGGING",target:{guards:{current:"target"}}});
 const pending=Promise.all(Array.from({length:33},()=>queryMessageHistory("synthetic-many-readers",{limit:10},{signal:new AbortController().signal})));
 await setImmediate();await setImmediate();built=true;finish({});const rows=await pending;assert.equal(rows.length,33);assert(rows.every(row=>Array.isArray(row.entries)));
});
