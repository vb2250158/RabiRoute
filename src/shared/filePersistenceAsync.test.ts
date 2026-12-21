import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { installDataMutationAuditSink, type RecordedDataMutationAudit } from "../observability/dataMutationAudit.js";
import { atomicWriteFile, renameFileWithRetry } from "./filePersistence.js";

test("async replacement preserves the old file, yields during contention and commits once", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-async-rename-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, "preview.json"), temporary = target + ".partial";
  await fs.writeFile(target, "before"); await fs.writeFile(temporary, "after");
  let attempts = 0, yielded = false;
  const timer = setTimeout(() => { yielded = true; }, 0);
  t.after(() => clearTimeout(timer));
  await renameFileWithRetry(temporary, target, { maxRenameAttempts: 3, retryDelayMs: 1, rename: async (source, destination) => {
    attempts++;
    assert.equal(await fs.readFile(target, "utf8"), "before");
    if (attempts < 3) throw Object.assign(new Error("contended"), { code: "EPERM" });
    assert.equal(yielded, true);
    await fs.rename(source, destination);
  } });
  assert.equal(attempts, 3);
  assert.equal(await fs.readFile(target, "utf8"), "after");
  assert.deepEqual(await fs.readdir(root), ["preview.json"]);
});

test("async replacement has a bounded failure and never retries unrelated filesystem errors", async () => {
  for (const [code, expected] of [["EPERM", 3], ["ENOENT", 1]] as const) {
    let attempts = 0;
    const failure = Object.assign(new Error("original failure"), { code });
    await assert.rejects(renameFileWithRetry("temporary", "target", {
      maxRenameAttempts: 3, retryDelayMs: 1,
      rename: async () => { attempts++; throw failure; }
    }), error => error === failure);
    assert.equal(attempts, expected);
  }
});

test("an async atomic write stages one immutable value and audits only the final outcome", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-async-atomic-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const records: RecordedDataMutationAudit[] = [];
  t.after(installDataMutationAuditSink(row => { records.push(row); }));
  const target = path.join(root, "nested", "instance.json");
  const value = Buffer.from("before");
  const writing = atomicWriteFile(target, value, { mode: 0o600 });
  value.fill(0);
  await writing;
  assert.equal(await fs.readFile(target, "utf8"), "before");
  if (process.platform !== "win32") assert.equal((await fs.stat(target)).mode & 0o777, 0o600);
  let attempts = 0;
  await atomicWriteFile(target, "after", { maxRenameAttempts: 2, retryDelayMs: 1, rename: async (temporary, destination) => {
    assert.equal(await fs.readFile(destination, "utf8"), "before");
    assert.equal(await fs.readFile(temporary, "utf8"), "after");
    if (++attempts === 1) throw Object.assign(new Error("busy"), { code: "EPERM" });
    await fs.rename(temporary, destination);
  } });
  const failed = Object.assign(new Error("denied"), { code: "EACCES" });
  await assert.rejects(atomicWriteFile(target, "rejected", { maxRenameAttempts: 2, retryDelayMs: 1,
    rename: async () => { throw failed; } }), error => error === failed);
  assert.equal(await fs.readFile(target, "utf8"), "after");
  assert.deepEqual(await fs.readdir(path.dirname(target)), ["instance.json"]);
  assert.deepEqual(records.map(row => [row.target.id, row.action, row.event, row.outcome]), [
    ["instance.json", "create", "atomic_file_replaced", "committed"],
    ["instance.json", "replace", "atomic_file_replaced", "committed"],
    ["instance.json", "replace", "atomic_file_replace_failed", "failed"]
  ]);
  assert.equal(records[1]?.after?.digest, createHash("sha256").update("after").digest("hex"));
  assert.match(records[2]?.before?.revision ?? "", /^5:\d+$/);
  assert.equal(records[2]?.error, failed);
});
