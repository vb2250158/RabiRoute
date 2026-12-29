import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { collectWatchedConfigFiles, configFilesSnapshot, type ConfigFileStamp } from "./configWatchSnapshot.js";
import { ManagerWatchBroker, type ManagerWatchSnapshotResult } from "./managerWatchBroker.js";

const routeRoot = path.resolve("fixture/routes"), rolesRoot = path.resolve("fixture/roles");
const first = path.join(rolesRoot, "example", "connections.json");
const second = path.join(routeRoot, "example", "adapterConfig.json");

test("only file probe timeouts defer config comparison", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let code = "";
  const read = async () => {
    if (code) throw Object.assign(new Error("fixture"), { code });
    return new Promise<never>(() => {});
  };
  t.mock.method(fs.promises, "access", read);
  t.mock.method(fs.promises, "stat", read);
  const discover = () => collectWatchedConfigFiles({
    routeRoot, rolesRoot, timeoutMs: 1500,
    readDirectory: async dir => dir === rolesRoot ? [{ name: "example", isDirectory: () => true }] : [],
    adapterConfigPath: () => second, personaConfigPath: () => first
  });
  const access = discover(), stat = configFilesSnapshot([first], 1500);
  await turn();
  t.mock.timers.tick(1500);
  const missed = await access, stalled = await stat;
  assert.equal(missed.partial, true);
  assert.deepEqual(missed.timedOutFiles, [first]);
  assert.equal(stalled.partial, true);
  assert.deepEqual(stalled.stamps, [[first, null]]);
  code = "ETIMEDOUT";
  assert.deepEqual((await discover()).timedOutFiles, [first]);
  for (code of ["ENOENT", "EPERM", "EACCES"]) {
    const absent = await discover();
    assert.deepEqual(absent.files, []);
    assert.deepEqual(absent.timedOutFiles, []);
    assert.deepEqual((await configFilesSnapshot([first], 1500)).stamps, [[first, "unavailable"]]);
  }
});

function sample(stamps: ConfigFileStamp[], absent: string[] = []): ManagerWatchSnapshotResult {
  const ordered = [...stamps].sort(([a], [b]) => a.localeCompare(b));
  const partial = absent.length > 0 || ordered.some(([, stamp]) => stamp === null || stamp === "unavailable");
  return { files: ordered.map(([file]) => file),
    snapshot: ordered.map(([file, stamp]) => `${file}|${stamp ?? "unavailable"}`).join("\n"),
    configStamps: [...ordered, ...absent.map(file => [file, null] as const)], partial,
    errors: partial ? ["probe unavailable"] : [] };
}

function fixture(t: test.TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let next: ManagerWatchSnapshotResult, baseline: string | undefined, beforeAccept: (() => Promise<void>) | undefined;
  const scans: ManagerWatchSnapshotResult[] = [], changes: string[] = [];
  let active = 0, maxActive = 0;
  const broker = new ManagerWatchBroker({
    request: () => ({ kind: "config", routeRoot, rolesRoot }),
    remotePollIntervalMs: 10, retryDelayMs: 1,
    createAttempt: () => ({ result: Promise.resolve(next), closed: Promise.resolve(), terminate() {} }),
    watchDirectory: () => ({ close() {} }),
    async onSnapshot(result) {
      maxActive = Math.max(maxActive, ++active);
      try {
        scans.push(result);
        await beforeAccept?.();
        if (baseline !== undefined && result.snapshot !== baseline) changes.push(result.snapshot);
        baseline = result.snapshot;
      } finally { active--; }
    }
  });
  t.after(() => broker.close());
  return {
    broker, scans, changes,
    pause(callback?: () => Promise<void>) { beforeAccept = callback; },
    maxActive: () => maxActive,
    async feed(value: ManagerWatchSnapshotResult) {
      next = value;
      const previous = scans.length;
      if (previous) t.mock.timers.tick(100);
      else broker.start();
      await turn();
      assert.equal(scans.length, previous + 1);
      return scans.at(-1)!;
    }
  };
}

test("access and stat stalls retain only the affected stamp and still report degraded", async t => {
  const f = fixture(t), original = sample([[first, "1|20"], [second, "2|30"]]);
  await f.feed(original);
  for (const stalled of [sample([[second, "2|30"]], [first]), sample([[first, null], [second, "2|30"]])]) {
    const scan = await f.feed(stalled);
    assert.equal(scan.snapshot, original.snapshot);
    assert.deepEqual(scan.files, original.files);
    assert.equal(f.broker.status().state, "degraded");
    assert.equal(f.broker.status().partial, true);
    await f.feed(original);
    assert.equal(f.broker.status().state, "ready");
  }
  assert.equal(f.changes.length, 0);
  await f.feed(sample([[second, "3|30"]], [first]));
  assert.equal(f.changes.length, 1);
  await f.feed(sample([[first, "4|20"], [second, "3|30"]]));
  assert.equal(f.changes.length, 2);
  await f.feed(sample([[second, null]]));
  assert.deepEqual(f.scans.at(-1)?.files, [second]);
  assert.equal(f.changes.length, 3);
  await f.feed(sample([[second, "unavailable"]]));
  assert.equal(f.changes.length, 4);
});

test("an initial unknown has no invented value and recovery is observed once", async t => {
  const f = fixture(t);
  await f.feed(sample([], [first]));
  await f.feed(sample([[first, null]]));
  assert.equal(f.changes.length, 0);
  await f.feed(sample([[first, "1|20"]]));
  await f.feed(sample([[first, "1|20"]]));
  assert.equal(f.changes.length, 1);
});

test("queued config refreshes cannot reenter an outstanding publication", async t => {
  const f = fixture(t);
  await f.feed(sample([[first, "1|20"]]));
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  f.pause(() => pause);
  await f.feed(sample([[first, "2|20"]]));
  f.broker.requestRefresh("pending A");
  f.broker.requestRefresh("pending B");
  await turn();
  assert.equal(f.scans.length, 2);
  f.pause();
  release();
  await turn();
  assert.equal(f.scans.length, 3);
  assert.equal(f.maxActive(), 1);
  assert.equal(f.changes.length, 1);
});
