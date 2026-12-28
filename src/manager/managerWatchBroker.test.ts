import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { withTestDeadline } from "../testFiniteDeadline.js";
import { listenManagerEndpoint } from "../managerEndpointPolicy.js";
import { pluginTreeSnapshot } from "./pluginWatchSnapshot.js";
import { pluginSnapshotConsumer, pluginVersionKey, pluginWatchRule } from "./pluginWatchPolicy.js";
import {
  ManagerWatchBroker,
  isUncPath,
  publicManagerWatchBrokerStatus,
  spawnConfigWatchSnapshotAttempt,
  type ConfigWatchSnapshotAttempt,
  type ManagerWatchDiagnostic,
  type ConfigWatchSnapshotResult
} from "./managerWatchBroker.js";

const cleanupRoots: string[] = [];

test("failed watch scans back off even when events arrive during an attempt", async t => {
  const started: number[] = [];
  const results: Array<ReturnType<typeof deferred<ConfigWatchSnapshotResult>>> = [];
  const broker = new ManagerWatchBroker({
    request: { kind: "plugin_tree", roots: [] },
    retryDelayMs: 50,
    attemptTimeoutMs: 30_000,
    createAttempt: () => {
      started.push(performance.now());
      const result = deferred<ConfigWatchSnapshotResult>();
      results.push(result);
      return { result: result.promise, closed: Promise.resolve(), terminate() {} };
    },
    onSnapshot() {}
  });
  t.after(async () => { broker.close(); await broker.closed(); });
  broker.start();
  await waitFor(() => results.length === 1);
  broker.requestRefresh("queued event");
  const firstFailure = performance.now();
  results[0].reject(new Error("busy filesystem"));
  await waitFor(() => results.length === 2, 10_000);
  assert.ok(started[1] - firstFailure >= 45);
  broker.requestRefresh("another queued event");
  const secondFailure = performance.now();
  results[1].reject(new Error("still busy"));
  await waitFor(() => results.length === 3, 10_000);
  assert.ok(started[2] - secondFailure >= 95);
});

afterEach(() => {
  for (const root of cleanupRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for config watch broker state.");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function listen(server: http.Server): Promise<number> {
  // OS-assigned ports can still be blocked by WHATWG Fetch.
  const endpoint = await listenManagerEndpoint({
    server,
    host: "127.0.0.1",
    policy: { mode: "auto" }
  });
  return endpoint.port;
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test("health fixture retries an OS-assigned port blocked by Fetch before serving requests", async (t) => {
  const server = http.createServer((_request, response) => response.end("ok"));
  t.after(() => closeServer(server));
  const address = server.address.bind(server);
  let reportedBlockedPort = false;
  t.mock.method(server, "address", () => {
    const boundAddress = address();
    if (!reportedBlockedPort && boundAddress && typeof boundAddress !== "string") {
      reportedBlockedPort = true;
      return { ...boundAddress, port: 6000 };
    }
    return boundAddress;
  });
  const close = t.mock.method(server, "close");

  const port = await listen(server);

  assert.equal(reportedBlockedPort, true);
  assert.ok(close.mock.callCount() >= 1, "the blocked allocation must be closed before retrying");
  assert.equal(port, (address() as { port: number }).port);
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("UNC detection is independent of the current platform path implementation", () => {
  assert.equal(isUncPath("\\\\example-host\\example-share\\project"), true);
  assert.equal(isUncPath("//example-host/example-share/project"), true);
  assert.equal(isUncPath("G:\\ExampleApp\\data\\route"), false);
  assert.equal(isUncPath("C:\\RabiRoute\\data"), false);
  assert.equal(isUncPath("/var/lib/rabiroute"), false);
});

test("public watch status exposes stable diagnostics without local or NAS error paths", () => {
  const status = publicManagerWatchBrokerStatus({
    state: "degraded",
    partial: true,
    errors: ["\\\\example-host\\private-share\\route: EACCES", "C:\\Users\\example-user\\private.json"],
    attempts: 3,
    timeouts: 1,
    restarts: 2,
    activeWorkerPid: 41_007,
    lastSuccessAt: "2026-09-01T00:00:00.000Z"
  });

  assert.deepEqual(status, {
    state: "degraded",
    partial: true,
    errorCount: 2,
    lastErrorCode: "MANAGER_WATCH_DEGRADED",
    attempts: 3,
    timeouts: 1,
    restarts: 2,
    activeWorkerPid: 41_007,
    lastSuccessAt: "2026-09-01T00:00:00.000Z"
  });
  assert.doesNotMatch(JSON.stringify(status), /example-host|Users|private\.json/);
});

test("a ten-second UNC snapshot hang is killed, retried, and never blocks a real health socket", async (t) => {
  const firstResult = deferred<ConfigWatchSnapshotResult>();
  let longHangTimer: NodeJS.Timeout | undefined;
  let attempts = 0;
  let terminated = 0;
  let firstClosedAt = 0;
  let secondStartedAt = 0;
  const terminationSignals: string[] = [];
  const lifecycleStates: string[] = [];
  const diagnostics: ManagerWatchDiagnostic[] = [];
  const createAttempt = (): ConfigWatchSnapshotAttempt => {
    attempts += 1;
    if (attempts === 2) secondStartedAt = performance.now();
    const closed = deferred<void>();
    if (attempts === 1) {
      longHangTimer = setTimeout(() => firstResult.resolve({
        files: [],
        snapshot: "late",
        partial: false,
        errors: []
      }), 10_000);
      longHangTimer.unref();
      return {
        pid: 41_001,
        result: firstResult.promise,
        closed: closed.promise,
        terminate(signal = "SIGTERM") {
          terminated += 1;
          terminationSignals.push(signal);
          if (longHangTimer) clearTimeout(longHangTimer);
          if (signal === "SIGKILL") {
            setTimeout(() => {
              firstClosedAt = performance.now();
              closed.resolve();
            }, 5);
          }
        }
      };
    }
    const result = new Promise<ConfigWatchSnapshotResult>(resolve => setTimeout(() => resolve({
      files: [],
      snapshot: "recovered",
      partial: false,
      errors: []
    }), 20));
    return {
      pid: 41_002,
      result,
      closed: closed.promise,
      terminate() {
        terminated += 1;
        closed.resolve();
      }
    };
  };

  const broker = new ManagerWatchBroker({
    request: {
      routeRoot: "G:\\ExampleApp\\data\\route",
      rolesRoot: "\\\\example-host\\example-share\\project\\data\\roles",
      explicitFiles: ["G:\\ExampleApp\\data\\manager.json"],
      operationTimeoutMs: 1_500
    },
    attemptTimeoutMs: 40,
    terminationCloseTimeoutMs: 10,
    forceTerminationCloseTimeoutMs: 20,
    retryDelayMs: 5,
    remotePollIntervalMs: 60_000,
    createAttempt,
    watchDirectory(directory) {
      assert.equal(isUncPath(directory), false, "UNC paths must never reach Manager fs.watch");
      return { close() {} };
    },
    onSnapshot: async () => {},
    onStatus: status => lifecycleStates.push(status.state),
    onDiagnostic: diagnostic => diagnostics.push(diagnostic)
  });
  t.after(() => broker.close());

  const server = http.createServer((request, response) => {
    if (request.url !== "/health") {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ live: true, configWatch: broker.status() }));
  });
  t.after(() => closeServer(server));
  const port = await listen(server);

  broker.start();
  const durations: number[] = [];
  for (let index = 0; index < 8; index += 1) {
    const startedAt = performance.now();
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    durations.push(performance.now() - startedAt);
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { live: boolean }).live, true);
    await new Promise(resolve => setTimeout(resolve, 8));
  }

  await waitFor(() => broker.status().state === "ready");
  assert.equal(attempts, 2);
  assert.equal(broker.status().timeouts, 1);
  assert.equal(broker.status().restarts, 1);
  assert.equal(broker.status().partial, false);
  assert.deepEqual(terminationSignals.slice(0, 2), ["SIGTERM", "SIGKILL"]);
  assert.ok(secondStartedAt >= firstClosedAt, "replacement starts only after the killed child closes");
  assert.ok(terminated >= 2, "both the timed-out and completed one-shot workers are reaped");
  assert.ok(lifecycleStates.includes("degraded"));
  assert.deepEqual(diagnostics.map(item => item.event), ["manager_watch_degraded", "manager_watch_recovered"]);
  assert.equal(diagnostics[0]!.status.activeWorkerPid, 41_001);
  assert.equal(diagnostics[0]!.timeoutMs, 40);
  assert.ok(diagnostics[0]!.durationMs >= 35);
  assert.match(diagnostics[0]!.error!.stack!, /Manager watch snapshot worker exceeded/);
  assert.equal(diagnostics[1]!.status.activeWorkerPid, 41_002);
  assert.equal(diagnostics[1]!.status.restarts, 1);
  assert.equal(diagnostics[1]!.error, undefined);
  assert.ok(Math.max(...durations) < 250, `health response exceeded budget: ${Math.max(...durations)}ms`);
});

test("an unconfirmed hard kill stays degraded without stacking another worker", async (t) => {
  const hanging = deferred<ConfigWatchSnapshotResult>();
  const neverClosed = deferred<void>();
  const terminationSignals: string[] = [];
  let attempts = 0;
  const diagnostics: ManagerWatchDiagnostic[] = [];
  const broker = new ManagerWatchBroker({
    request: {
      routeRoot: "G:\\ExampleApp\\data\\route",
      rolesRoot: "\\\\example-host\\example-share\\project\\data\\roles"
    },
    attemptTimeoutMs: 20,
    terminationCloseTimeoutMs: 10,
    forceTerminationCloseTimeoutMs: 10,
    retryDelayMs: 5,
    createAttempt: () => {
      attempts += 1;
      return {
        pid: 41_006,
        result: hanging.promise,
        closed: neverClosed.promise,
        terminate(signal = "SIGTERM") {
          terminationSignals.push(signal);
        }
      };
    },
    onSnapshot: async () => {},
    onDiagnostic: diagnostic => {
      diagnostics.push(diagnostic);
      throw new Error("diagnostic sink unavailable");
    }
  });
  t.after(() => broker.close());

  broker.start();
  await waitFor(() => broker.status().errors.some(error => error.startsWith("termination_failed:")));
  await new Promise(resolve => setTimeout(resolve, 40));

  assert.equal(broker.status().state, "degraded");
  assert.equal(broker.status().partial, true);
  assert.equal(broker.status().activeWorkerPid, 41_006);
  assert.equal(attempts, 1, "an unconfirmed child must not overlap a replacement");
  assert.deepEqual(terminationSignals, ["SIGTERM", "SIGKILL"]);
  assert.equal(diagnostics.length, 2, "timeout and unconfirmed termination are separate incidents");
  assert.match(diagnostics[1]!.error!.message, /termination_failed:/);
  assert.equal(diagnostics[1]!.status.activeWorkerPid, 41_006);

  const closeStartedAt = performance.now();
  broker.close();
  await assert.rejects(broker.closed(), /termination_failed:/);
  assert.ok(performance.now() - closeStartedAt < 100, "broker.close must reject within its termination deadlines");
  assert.equal(broker.status().state, "degraded");
  assert.equal(broker.status().partial, true);
  assert.equal(broker.status().activeWorkerPid, 41_006);
});

test("plugin roots share the broker: local trees use native watch and UNC trees only use child polling", async (t) => {
  const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-plugin-watch-local-"));
  cleanupRoots.push(localRoot);
  const remoteRoot = "\\\\example-host\\example-share\\project\\plugins";
  const unprovenDriveRoot = "G:\\ExampleApp\\plugins";
  const watched: Array<{ directory: string; recursive: boolean }> = [];
  const ensured: string[] = [];
  const closed: string[] = [];
  const attemptClosed = deferred<void>();
  const snapshots: string[] = [];
  const broker = new ManagerWatchBroker({
    request: { kind: "plugin_tree", roots: [localRoot, remoteRoot, unprovenDriveRoot] },
    remotePollIntervalMs: 60_000,
    createAttempt: () => ({
      pid: 41_005,
      result: Promise.resolve({
        files: [
          path.join(localRoot, "bundle.json"),
          `${remoteRoot}\\bundle.json`,
          `${unprovenDriveRoot}\\bundle.json`
        ],
        snapshot: "plugin-snapshot-a",
        partial: false,
        errors: []
      }),
      closed: attemptClosed.promise,
      terminate: () => attemptClosed.resolve()
    }),
    watchDirectory(directory, options) {
      watched.push({ directory, recursive: options.recursive === true });
      return { close: () => closed.push(directory) };
    },
    ensureLocalDirectory(directory) {
      ensured.push(directory);
    },
    onSnapshot: result => { snapshots.push(result.snapshot); }
  });
  t.after(() => broker.close());

  broker.start();
  await waitFor(() => broker.status().state === "ready");

  assert.deepEqual(watched, [{ directory: path.resolve(localRoot), recursive: true }]);
  assert.deepEqual(ensured, [path.resolve(localRoot)]);
  assert.equal(watched.some(item => isUncPath(item.directory)), false);
  assert.deepEqual(snapshots, ["plugin-snapshot-a"]);
  broker.close();
  await broker.closed();
  assert.deepEqual(closed, [path.resolve(localRoot)]);
  assert.equal(broker.status().activeWorkerPid, undefined);
});

test("only local directories are armed with fs.watch while UNC directories use polling", async (t) => {
  const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-config-watch-local-"));
  cleanupRoots.push(localRoot);
  const localRouteRoot = path.join(localRoot, "route");
  const remoteRolesRoot = "\\\\example-host\\example-share\\project\\data\\roles";
  fs.mkdirSync(localRouteRoot, { recursive: true });
  const watched: string[] = [];
  const closed: string[] = [];
  const attemptClosed = deferred<void>();
  const broker = new ManagerWatchBroker({
    request: {
      routeRoot: localRouteRoot,
      rolesRoot: remoteRolesRoot,
      explicitFiles: [path.join(localRoot, "manager.json")]
    },
    remotePollIntervalMs: 60_000,
    createAttempt: () => ({
      pid: 41_003,
      result: Promise.resolve({
        files: [
          path.join(localRouteRoot, "YeYu", "adapterConfig.json"),
          path.join(localRoot, "manager.json"),
          `${remoteRolesRoot}\\YeYu\\personaConfig.json`
        ],
        snapshot: "snapshot-a",
        partial: false,
        errors: []
      }),
      closed: attemptClosed.promise,
      terminate: () => attemptClosed.resolve()
    }),
    watchDirectory(directory) {
      watched.push(directory);
      return { close: () => closed.push(directory) };
    },
    onSnapshot: async () => {}
  });
  t.after(() => broker.close());

  broker.start();
  await waitFor(() => broker.status().state === "ready");

  assert.ok(watched.includes(path.resolve(localRouteRoot)));
  assert.ok(watched.includes(path.resolve(localRoot)));
  assert.equal(watched.some(isUncPath), false);
  broker.close();
  await broker.closed();
  assert.deepEqual(new Set(closed), new Set(watched));
  assert.equal(broker.status().activeWorkerPid, undefined);
});

test("a completed one-shot worker may exit naturally before termination is attempted", async (t) => {
  const closed = deferred<void>();
  let terminationAttempts = 0;
  const broker = new ManagerWatchBroker({
    request: {
      routeRoot: "G:\\ExampleApp\\data\\route",
      rolesRoot: "G:\\ExampleApp\\data\\roles"
    },
    terminationCloseTimeoutMs: 50,
    remotePollIntervalMs: 60_000,
    createAttempt: () => ({
      pid: 41_008,
      result: Promise.resolve({
        files: [],
        snapshot: "snapshot-a",
        partial: false,
        errors: []
      }),
      closed: closed.promise,
      terminate() {
        terminationAttempts += 1;
        closed.resolve();
      }
    }),
    onSnapshot: async () => {}
  });
  t.after(() => broker.close());

  setTimeout(() => closed.resolve(), 10);
  broker.start();
  await waitFor(() => broker.status().activeWorkerPid === undefined);

  assert.equal(terminationAttempts, 0);
  assert.equal(broker.status().state, "ready");
  assert.deepEqual(broker.status().errors, []);
});

test("close terminates an active worker and suppresses timeout retries", async () => {
  const hanging = deferred<ConfigWatchSnapshotResult>();
  const closed = deferred<void>();
  let attempts = 0;
  let terminated = 0;
  const broker = new ManagerWatchBroker({
    request: {
      routeRoot: "G:\\ExampleApp\\data\\route",
      rolesRoot: "\\\\example-host\\example-share\\project\\data\\roles"
    },
    attemptTimeoutMs: 30,
    retryDelayMs: 5,
    createAttempt: () => {
      attempts += 1;
      return {
        pid: 41_004,
        result: hanging.promise,
        closed: closed.promise,
        terminate() {
          terminated += 1;
          closed.resolve();
        }
      };
    },
    onSnapshot: async () => {}
  });

  broker.start();
  await waitFor(() => broker.status().activeWorkerPid === 41_004);
  broker.close();
  await new Promise(resolve => setTimeout(resolve, 80));

  assert.equal(terminated, 1);
  assert.equal(attempts, 1);
  assert.equal(broker.status().state, "closed");
  assert.equal(broker.status().activeWorkerPid, undefined);
});

test("the production snapshot attempt exits after reading a local fixture", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-config-watch-worker-"));
  cleanupRoots.push(root);
  const routeRoot = path.join(root, "route");
  const rolesRoot = path.join(root, "roles");
  fs.mkdirSync(path.join(routeRoot, "route-a"), { recursive: true });
  fs.mkdirSync(path.join(rolesRoot, "YeYu"), { recursive: true });
  fs.writeFileSync(path.join(routeRoot, "route-a", "adapterConfig.json"), "{}", "utf8");
  fs.writeFileSync(path.join(rolesRoot, "YeYu", "personaConfig.json"), "{}", "utf8");

  const attempt = spawnConfigWatchSnapshotAttempt({ routeRoot, rolesRoot, operationTimeoutMs: 500 });
  t.after(() => attempt.terminate());
  const result = await withTestDeadline(attempt.result, 10_000);
  await withTestDeadline(attempt.closed, 10_000);

  assert.equal(result.partial, false);
  assert.ok(result.files.includes(path.join(routeRoot, "route-a", "adapterConfig.json")));
  assert.ok(result.files.includes(path.join(rolesRoot, "YeYu", "personaConfig.json")));
});

function pluginWatchFiles(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    name: index + ".js", isFile: () => true, isDirectory: () => false
  }));
}

test("a slow plugin read leaves other slots free to finish the rest of the scan", async t => {
  const files = pluginWatchFiles(100);
  const delayed = deferred<void>();
  let reads = 0;
  t.mock.method(fs.promises, "readdir", async () => files);
  t.mock.method(fs.promises, "stat", async () => {
    if (++reads === 1) await delayed.promise;
    return { mtimeMs: 1, size: 2 };
  });
  const scan = pluginTreeSnapshot({ kind: "plugin_tree", roots: ["catalog"], operationTimeoutMs: 30_000 });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, files.length);
  } finally {
    delayed.resolve();
  }
  const result = await scan;
  assert.equal(result.partial, false);
  assert.equal(result.files.length, files.length);
  const repeated = await pluginTreeSnapshot({ kind: "plugin_tree", roots: ["catalog"] });
  assert.deepEqual(result, repeated);
});

test("a timed-out filesystem read retains its slot and a saturated scan cannot replace a published group", async t => {
  const files = pluginWatchFiles(100);
  const root = path.resolve("profiles");
  let reads = 0;
  const stalled = deferred<void>();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(fs.promises, "readdir", async () => files);
  t.mock.method(fs.promises, "stat", async () => {
    if (++reads > 1) await stalled.promise;
    return { mtimeMs: 1, size: 2 };
  });
  const scan = pluginTreeSnapshot({
    kind: "plugin_tree", roots: [root], operationTimeoutMs: 100,
    selection: { packageRoots: [], versions: [], profileFiles: files.map(file => path.join(root, file.name)) }
  });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 33);
    t.mock.timers.tick(100);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 33);
    const result = await scan;
    assert.equal(result.partial, true);
    assert.equal(result.errors.length, 32);
    const reload = t.mock.fn(async () => {});
    const consume = pluginSnapshotConsumer(reload);
    const good = { files: [], snapshot: "", pluginGroups: { "": "base" }, partial: false, errors: [] };
    await consume(good);
    await consume(result);
    await consume(good);
    assert.equal(reload.mock.callCount(), 0);
  } finally {
    stalled.resolve();
  }
});

for (const mixed of [false, true]) {
  test("stalled directory reads share the scan limit" + (mixed ? " with file reads" : " across directories"), async t => {
    const entries = Array.from({ length: 96 }, (_, index) => {
      const directory = !mixed || index % 2 === 0;
      return { name: String(index), isDirectory: () => directory, isFile: () => !directory };
    });
    const stalled = deferred<void>();
    let directories = 0;
    let files = 0;
    let root = true;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(fs.promises, "readdir", async () => {
      if (root) {
        root = false;
        return entries;
      }
      directories++;
      await stalled.promise;
      return [];
    });
    t.mock.method(fs.promises, "stat", async () => {
      files++;
      await stalled.promise;
      return { mtimeMs: 1, size: 2 };
    });
    const scan = pluginTreeSnapshot({ kind: "plugin_tree", roots: ["catalog"], operationTimeoutMs: 100 });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(directories, mixed ? 16 : 32);
      assert.equal(files, mixed ? 16 : 0);
      t.mock.timers.tick(100);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(directories + files, 32);
      const result = await scan;
      assert.equal(result.partial, true);
      assert.equal(result.errors.length, 32);
      assert.equal(result.snapshot, "");
      assert.deepEqual(result.files, []);
    } finally {
      stalled.resolve();
      await scan;
    }
  });
}

test("a missing profile directory cannot publish half a profile or block independent scans", async t => {
  const roots = ["primary", "secondary", "packages"].map(name => path.resolve(name));
  const selection = {
    packageRoots: [roots[2]!], versions: [],
    profileFiles: roots.slice(0, 2).map(root => path.join(root, "profile.json"))
  };
  let unavailable: string | undefined;
  let revision = 1;
  t.mock.method(fs.promises, "readdir", async (root: string) => {
    if (root === unavailable) throw Object.assign(new Error("Unavailable"), { code: "EACCES" });
    return root === roots[2] ? [] : [{ name: "profile.json", isFile: () => true, isDirectory: () => false }];
  });
  t.mock.method(fs.promises, "stat", async (file: string) => ({
    size: 1, mtimeMs: file === selection.profileFiles[1] ? revision : 1
  }));
  const reload = t.mock.fn(async () => {});
  const consume = pluginSnapshotConsumer(reload);
  const scan = async () => {
    const result = await pluginTreeSnapshot({ kind: "plugin_tree", roots, selection });
    assert.equal(result.partial, unavailable !== undefined);
    await consume(result);
  };
  await scan();
  unavailable = roots[0];
  await scan();
  unavailable = undefined;
  await scan();
  assert.equal(reload.mock.callCount(), 0);
  unavailable = roots[2];
  revision++;
  await scan();
  assert.equal(reload.mock.callCount(), 1);
  unavailable = undefined;
  await scan();
  assert.equal(reload.mock.callCount(), 1);
});

test("plugin snapshots keep stable ordering and retain healthy files when another root is absent", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-plugin-snapshot-"));
  cleanupRoots.push(root);
  const packages = path.join(root, "packages");
  const missing = path.join(root, "missing");
  fs.mkdirSync(path.join(packages, ".runtime"), { recursive: true });
  fs.writeFileSync(path.join(packages, ".runtime", "ignored.json"), "{}");
  fs.writeFileSync(path.join(packages, "ignored.tmp"), "{}");
  const expected = Array.from({ length: 70 }, (_, index) => path.join(packages, `entry-${index}.json`));
  for (const entry of expected) fs.writeFileSync(entry, "{}");
  expected.sort((left, right) => left.localeCompare(right));

  const snapshots: ConfigWatchSnapshotResult[] = [];
  for (const roots of [[missing, packages], [packages, missing, packages]]) {
    const attempt = spawnConfigWatchSnapshotAttempt({ kind: "plugin_tree", roots });
    t.after(() => attempt.terminate());
    const result = await withTestDeadline(attempt.result, 10_000);
    await withTestDeadline(attempt.closed, 10_000);
    assert.deepEqual(result.files, expected);
    assert.equal(result.partial, true);
    assert.equal(result.errors.length, 1);
    assert.ok(result.errors[0]?.startsWith(`${missing}:`));
    snapshots.push(result);
  }
  assert.equal(snapshots[0]!.snapshot, snapshots[1]!.snapshot);
});

test("only selected plugin versions, retained revisions and the active profile wake the loader", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-version-watch-"));
  cleanupRoots.push(root);
  const catalog = path.join(root, "packages");
  const profile = path.join(root, "desktop.json");
  fs.writeFileSync(profile, "{}");
  const write = (n: number, value: string) => {
    const dir = path.join(catalog, "example", "0.1." + n, "src");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "entry.js"), value);
  };
  for (let i = 0; i <= 40; i++) write(i, "a");
  const selection = {
    packageRoots: [catalog], profileFiles: [profile],
    versions: [39, 40, 41].map(n => pluginVersionKey("example", "0.1." + n))
  };
  const rule = pluginWatchRule(selection, catalog);
  assert.equal(rule.group("example/0.1.1/src/entry.js"), undefined);
  assert.equal(rule.group("example/0.1.40", "change"), undefined);
  assert.ok(rule.group("example/0.1.40", "rename"));
  assert.ok(rule.group("example\\0.1.40\\src\\entry.js", "change"));
  const changes: number[][] = [];
  const consume = pluginSnapshotConsumer(async reuse => {
    changes.push([39, 40, 41].filter(n => !reuse("example", "0.1." + n)));
  });
  async function scan() {
    const attempt = spawnConfigWatchSnapshotAttempt({ kind: "plugin_tree", roots: [root, catalog], selection });
    t.after(() => attempt.terminate());
    const result = await withTestDeadline(attempt.result, 15_000);
    await withTestDeadline(attempt.closed, 15_000);
    assert.equal(result.partial, false);
    assert.deepEqual(result.files, []);
    await consume(result);
    return Object.keys(result.pluginGroups!);
  }
  assert.deepEqual(await scan(), ["", ...selection.versions.slice(0, 2)]);
  write(5, "inactive");
  fs.writeFileSync(path.join(root, "desktop.backup.json"), "backup");
  await scan();
  assert.deepEqual(changes, []);
  write(40, "modified");
  write(41, "installed");
  await scan();
  fs.writeFileSync(profile, "{ }");
  await scan();
  fs.unlinkSync(path.join(catalog, "example", "0.1.39", "src", "entry.js"));
  await scan();
  assert.deepEqual(changes, [[40, 41], [], [39]]);
});

test("a failed publication keeps its last snapshot and partial scans cannot report deletion", async () => {
  let calls = 0;
  const consume = pluginSnapshotConsumer(async () => {
    if (++calls === 1) throw new Error("unavailable");
  });
  const base = { files: [], snapshot: "", partial: false, errors: [] };
  const next = { ...base, pluginGroups: { "example/0.1.0": "updated" } };
  await consume({ ...base, pluginGroups: { "example/0.1.0": "old" } });
  await consume({ ...base, partial: true, pluginGroups: {} });
  assert.equal(calls, 0);
  await assert.rejects(consume(next), /unavailable/);
  await consume(next);
  await consume(next);
  assert.equal(calls, 2);
});

test("an unavailable override does not invalidate a bundled copy of the same version", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-layer-watch-"));
  cleanupRoots.push(root);
  const roots = ["overrides", "bundled"].map(name => path.join(root, name));
  const layer = (i: number) => path.join(roots[i]!, "example", "0.1.0");
  for (const i of [0, 1]) {
    fs.mkdirSync(layer(i), { recursive: true });
    fs.writeFileSync(path.join(layer(i), "entry.js"), "original");
  }
  const selection = { packageRoots: roots, profileFiles: [], versions: [pluginVersionKey("example", "0.1.0")] };
  const reloaded: boolean[] = [];
  const consume = pluginSnapshotConsumer(async reuse => { reloaded.push(!reuse("example", "0.1.0")); });
  async function scan(partial: boolean) {
    const attempt = spawnConfigWatchSnapshotAttempt({ kind: "plugin_tree", roots, selection });
    t.after(() => attempt.terminate());
    const result = await withTestDeadline(attempt.result, 15_000);
    await withTestDeadline(attempt.closed, 15_000);
    assert.equal(result.partial, partial);
    await consume(result);
  }
  const detached = path.join(root, "detached");
  await scan(false);
  fs.renameSync(roots[0]!, detached);
  await scan(true);
  assert.deepEqual(reloaded, []);
  fs.writeFileSync(path.join(layer(1), "entry.js"), "new bundled code");
  await scan(true);
  assert.deepEqual(reloaded, [true]);
  fs.renameSync(detached, roots[0]!);
  await scan(false);
  assert.deepEqual(reloaded, [true]);
});
