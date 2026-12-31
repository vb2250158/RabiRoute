import assert from "node:assert/strict";
import { fork, type ForkOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createManagerOperationalLog } from "./operationalLog.js";
import { createStorageStartupProcess } from "./storageStartupProcess.js";

function tempRoot(t: test.TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-storage-log-"));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^rabi-storage-log-[A-Za-z0-9_-]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

for (const point of ["stat", "expired", "over_size"] as const) {
  test("concurrent rotation can remove a shard at " + point + " without losing the current record", async t => {
    const log = createManagerOperationalLog({
      rootDir: tempRoot(t), now: () => new Date("2026-08-05T02:00:00Z"),
      retentionDays: point === "over_size" ? 5 : 1, maxTotalBytes: 1024 * 1024
    });
    fs.mkdirSync(log.logDirectory, { recursive: true });
    const oldFile = path.join(log.logDirectory, "manager-operations-2026-08-04.jsonl");
    fs.writeFileSync(oldFile, point === "over_size" ? Buffer.alloc(1024 * 1024 + 1) : "previous");
    const stat = fs.promises.stat.bind(fs.promises);
    const unlink = fs.promises.unlink.bind(fs.promises);
    let raced = 0;
    const rotate = (file: fs.PathLike) => {
      if (file === oldFile && !raced) { raced++; fs.unlinkSync(oldFile); }
    };
    if (point === "stat") {
      t.mock.method(fs.promises, "stat", (file: fs.PathLike) => { rotate(file); return stat(file); });
    } else {
      t.mock.method(fs.promises, "unlink", (file: fs.PathLike) => { rotate(file); return unlink(file); });
    }
    log.record("info", "fixture_rotation");
    try {
      await log.flush();
      assert.equal(raced, 1);
      assert.equal(log.status().state, "healthy");
      assert.equal(log.status().pendingRecords, 0);
      const line = fs.readFileSync(path.join(log.logDirectory, "manager-operations-2026-08-05.jsonl"), "utf8");
      assert.equal(JSON.parse(line).event, "fixture_rotation");
    } finally {
      t.mock.restoreAll();
      await log.flush();
    }
  });
}

test("real shard access failures keep the original record queued until a successful flush", async t => {
  const log = createManagerOperationalLog({ rootDir: tempRoot(t), now: () => new Date("2026-08-05T02:00:00Z") });
  fs.mkdirSync(log.logDirectory, { recursive: true });
  const shard = path.join(log.logDirectory, "manager-operations-2026-08-05.jsonl");
  fs.writeFileSync(shard, "");
  const stat = fs.promises.stat.bind(fs.promises);
  t.mock.method(fs.promises, "stat", async (file: fs.PathLike) => {
    if (file === shard) throw Object.assign(new Error("fixture denied"), { code: "EACCES" });
    return stat(file);
  });
  log.record("info", "fixture_denied");
  try {
    await assert.rejects(log.flush(), { code: "EACCES" });
    assert.equal(log.status().state, "degraded");
    assert.equal(log.status().pendingRecords, 1);
  } finally {
    t.mock.restoreAll();
    await log.flush();
  }
  assert.equal(JSON.parse(fs.readFileSync(shard, "utf8")).event, "fixture_denied");
  assert.equal(log.status().state, "healthy");
});

test("one plan child runs daily retention once and flushes all eight stage boundaries", async t => {
  const root = tempRoot(t), rolesRoot = path.join(root, "roles"), roleId = "Sample";
  fs.mkdirSync(path.join(rolesRoot, roleId), { recursive: true });
  const dir = path.join(root, "logs", "manager");
  fs.mkdirSync(dir, { recursive: true });
  const prelude = path.join(root, "observe.mjs"), trace = path.join(root, "observed.json");
  fs.writeFileSync(prelude, `
    import fs from "node:fs";
    import path from "node:path";
    const root = process.env.RABIROUTE_STATE_ROOT;
    const dir = path.join(root, "logs", "manager");
    const counts = { scans: 0, appends: 0, stats: 0 };
    for (const [key, counter] of Object.entries({ readdir: "scans", appendFile: "appends", stat: "stats" })) {
      const prior = fs.promises[key];
      fs.promises[key] = function (name, ...rest) {
        if (typeof name === "string" && (name === dir || path.dirname(name) === dir)) counts[counter]++;
        return prior.call(this, name, ...rest);
      };
    }
    process.on("exit", () => fs.writeFileSync(path.join(root, "observed.json"), JSON.stringify(counts)));
  `);
  const spawn = ((entry: string, args: string[], options: ForkOptions) => fork(entry, args, {
    ...options,
    env: { ...options.env, RABIROUTE_STATE_ROOT: root, RABIROUTE_OPERATION_LOG_GROUPS: "storage" },
    execArgv: [...(options.execArgv ?? []), "--import", pathToFileURL(prelude).href]
  })) as typeof fork;
  const child = createStorageStartupProcess({ kind: "plan", rolesRoot, roleId, allowMigration: false }, undefined, spawn);
  try { await child.result; } finally { await child.cancel(); }
  const files = fs.readdirSync(dir).filter(name => name.endsWith(".jsonl")).sort();
  const records = files.flatMap(name => fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n").map(line => JSON.parse(line)));
  assert.deepEqual(records.map(r => [r.action, r.outcome]),
    ["lifecycle", "layout", "feedback", "packages"].flatMap(s => [[s, "started"], [s, "completed"]]));
  const counts = JSON.parse(fs.readFileSync(trace, "utf8"));
  assert.equal(counts.appends, 8);
  assert.equal(counts.scans, files.length);
});
