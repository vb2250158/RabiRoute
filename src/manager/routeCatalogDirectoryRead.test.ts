import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Worker } from "node:worker_threads";
import { BoundedStorageStartup, StorageTerminationError } from "./boundedStorageStartup.js";
import { readCatalogDirectory, useCatalogDirectoryThread } from "./routeCatalogDirectoryRead.js";

const request = { requestId: "capture", attemptToken: "first", catalog: "routes" as const, root: path.resolve("fixtures") };
const answer = { ...request, names: ["current"] };

function fixture(timeout = 60) {
  let attempts = 0;
  const events = Object.assign(new EventEmitter(), { terminate() { attempts++; return Promise.resolve(1); } });
  const task = readCatalogDirectory(request, timeout, (url, options) => {
    assert.match(url.pathname, /\/startupDirectoryNames\.(js|ts)$/);
    assert.deepEqual(options.env, {});
    assert.deepEqual(options.workerData, { kind: "startup-directory", task: request });
    return events as unknown as Worker;
  });
  return { task, events, attempts: () => attempts };
}

test("directory workers are restricted to trusted Windows drive paths", () => {
  for (const root of ["", "relative", "\\roles", "\\\\server\\share", "\\\\?\\UNC\\s\\r", "\\\\.\\GLOBALROOT\\x", "C:cwd"]) {
    assert.equal(useCatalogDirectoryThread(root), false);
  }
  if (process.platform !== "win32" || !/^[A-Za-z]:$/.test(process.env.SystemDrive ?? "")) return;
  const drive = process.env.SystemDrive!;
  assert.equal(useCatalogDirectoryThread(drive + "\\roles"), true);
  assert.equal(useCatalogDirectoryThread("\\\\?\\" + drive + "\\roles"), true);
  assert.equal(useCatalogDirectoryThread((drive.toUpperCase() === "Z:" ? "Y:" : "Z:") + "\\roles"), false);
});

test("one directory read publishes after its own clean exit and joins cancellation", async () => {
  const { task, events, attempts } = fixture();
  assert.equal(task.phase, "starting");
  events.emit("online");
  assert.equal(task.phase, "awaiting_result");
  events.emit("message", answer);
  assert.equal(task.phase, "awaiting_close");
  let done = false;
  void task.result.then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  events.emit("exit", 0);
  assert.deepEqual(await task.result, answer.names);
  await task.cancel();
  await task.waitForExit!();
  assert.equal(attempts(), 0);
});

test("a mismatched identity, untrusted name, extra reply or failed exit cannot publish", async () => {
  for (const change of [
    { requestId: "stale" }, { attemptToken: "stale" }, { root: request.root + "-other" }, { catalog: "roles" },
    { names: ["../extra"] }, { names: [""] }, { names: ["_alias"] }, { names: [true] }, { names: new Array(1) }
  ]) {
    const { task, events } = fixture();
    events.emit("message", { ...answer, ...change });
    events.emit("exit", 0);
    await assert.rejects(task.result, /directory read failed/);
  }
  for (const failure of ["missing", "error", "messageerror", "duplicate", "exit"]) {
    const { task, events } = fixture();
    if (failure !== "missing") events.emit("message", answer);
    if (failure === "duplicate") events.emit("message", answer);
    if (failure === "error" || failure === "messageerror") events.emit(failure, new Error("private"));
    events.emit("exit", failure === "exit" ? 1 : 0);
    await assert.rejects(task.result, /^Error: Storage directory read failed\.$/);
  }
  for (const change of [{ requestId: "" }, { attemptToken: " " }, { root: "relative" }, { root: "" }]) {
    assert.throws(() => readCatalogDirectory({ ...request, ...change }), /directory identity/);
  }
});

test("cancellation after IPC refuses a late successful exit", async () => {
  const { task, events, attempts } = fixture();
  events.emit("message", answer);
  events.emit("online");
  assert.equal(task.phase, "awaiting_close");
  const failure = assert.rejects(task.result, /directory read failed/);
  const cancel = task.cancel();
  assert.equal(cancel, task.cancel());
  assert.equal(attempts(), 1);
  let closed = false;
  void task.waitForExit!().then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  events.emit("exit", 0);
  await Promise.all([cancel, failure]);
  assert.equal(closed, true);
});

test("a termination promise is not an exit, and an unconfirmed stop blocks the batch", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { task, events, attempts } = fixture(20);
  const scope = new BoundedStorageStartup({ concurrency: 1, itemTimeoutMs: 10, batchTimeoutMs: 120 });
  let created = 0;
  const work = scope.run([0, 1], () => { created++; return task; },
    () => assert.fail("stopped worker published"), () => assert.fail("lost exit reported as normal item"));
  const failed = assert.rejects(work, StorageTerminationError);
  for (const ms of [10, 20, 20]) {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  }
  await failed;
  assert.equal(created, 1);
  assert.equal(attempts(), 2);
  let exited = false;
  const closed = scope.waitForExit().then(() => { exited = true; });
  await Promise.resolve();
  assert.equal(exited, false);
  events.emit("exit", 1);
  await closed;
});

test("real workers distinguish role names, route names, absent folders, invalid paths and junctions", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-worker-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "entries");
  fs.mkdirSync(folder);
  for (const name of ["Example", "_role", "a--b", "用户", "has space"]) fs.mkdirSync(path.join(folder, name));
  fs.writeFileSync(path.join(folder, "File"), "");
  fs.symlinkSync(root, path.join(folder, "link"), process.platform === "win32" ? "junction" : "dir");
  const run = (catalog: "routes" | "roles", target = folder) => readCatalogDirectory({ ...request, catalog, root: target });
  const sorted = (names: string[]) => names.sort((a, b) => a.localeCompare(b));
  assert.deepEqual(await run("routes").result, sorted(["Example", "用户"]));
  assert.deepEqual(await run("roles").result, sorted(["Example", "_role", "a--b", "用户"]));
  assert.deepEqual(await run("roles", path.join(root, "missing")).result, []);
  await assert.rejects(run("routes", path.join(folder, "File")).result, /directory read failed/);
  const active = run("roles");
  const failure = assert.rejects(active.result, /directory read failed/);
  await active.cancel();
  await failure;
});
