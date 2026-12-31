import assert from "node:assert/strict";
import type { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { BoundedStorageStartup, type StorageAttempt, type StorageItemFailure } from "./boundedStorageStartup.js";
import { ProgressiveRouteCatalogStartup } from "./progressiveRouteCatalogStartup.js";
import { RouteCatalogStartupLifecycle } from "./routeCatalogStartupLifecycle.js";
import type { RouteCatalogTransactionInput } from "./routeCatalogTransaction.js";
import { createStorageStartupProcess, type StorageStartupTask } from "./storageStartupProcess.js";

const input: RouteCatalogTransactionInput = {
  requestId: "test", attemptToken: "token", operationId: "capture",
  rootDir: path.resolve("sensitive-root"), routeRoot: path.resolve("sensitive-route"), rolesRoot: path.resolve("sensitive-role"),
  managerPort: 19000, readOnly: true, operation: { kind: "capture" }
};

test("a batch reports expired queued items separately from a running child, without launching them", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const issues: string[] = [];
  let spawned = 0;
  const scope = new BoundedStorageStartup({ concurrency: 1, itemTimeoutMs: 40, batchTimeoutMs: 20 });
  const run = scope.run([1, 2, 3], () => {
    spawned++;
    return { result: new Promise<void>(() => {}), async cancel() {} };
  }, () => assert.fail("timeout published"), (_item, failure) => { issues.push(failure.kind); });
  t.mock.timers.tick(20);
  await run;
  assert.equal(spawned, 1);
  assert.deepEqual(issues, ["batch_timeout", "batch_expired", "batch_expired"]);
});

test("an item timeout captures its last IPC phase before cancellation joins the close event", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  for (const phase of ["starting", "awaiting_result", "awaiting_close"]) {
    let killed = 0;
    const child = Object.assign(new EventEmitter(), { kill() { killed++; child.emit("close", 1); return true; } });
    const scope = new BoundedStorageStartup({ itemTimeoutMs: 12, batchTimeoutMs: 80 });
    const failures: StorageItemFailure[] = [];
    const run = scope.run(["opaque"], () => createStorageStartupProcess<string[]>(
      { kind: "directories", root: input.rolesRoot }, 50, (() => child) as unknown as typeof fork
    ), () => assert.fail("timeout published"), (_item, issue) => { failures.push(issue); });
    if (phase !== "starting") child.emit("spawn");
    if (phase === "awaiting_close") child.emit("message", { ok: true, value: ["sensitive-result"] });
    t.mock.timers.tick(12);
    await run;
    assert.equal(killed, 1);
    assert.deepEqual(failures, [{ kind: "item_timeout", phase }]);
    await scope.waitForExit();
  }
});

for (const stage of ["catalog_recovery", "route_directories", "route", "role_directories", "persona"]) {
  test("catalog reports only the first bounded cause at " + stage + " and clears it on a fresh attempt", async () => {
    let failing = true;
    const loader = new ProgressiveRouteCatalogStartup({
      processFactory: <T>(task: StorageStartupTask): StorageAttempt<T> => {
        const phase = task.kind === "directories" ? task.catalog === "routes" ? "route_directories" : "role_directories" : task.kind;
        const contents = task.kind === "directories" ? ["sensitive-id"] : task.kind === "catalog_recovery" ? true :
          task.kind === "persona" ? { isPersona: false } : null;
        return { result: failing && phase === stage ? Promise.reject(new Error("sensitive-reason"))
          : Promise.resolve(contents as T), async cancel() {} };
      }
    });
    let notice!: (e: Error) => void;
    const received = new Promise<Error>(resolve => { notice = resolve; });
    const lifecycle = new RouteCatalogStartupLifecycle({
      attemptFactory(operation, identity, publish) {
        return loader.attempt({ ...input, operation, ...identity }, publish ?? (() => {}));
      },
      retryBaseMs: 60_000, apply() {}, onFailure: notice
    });
    lifecycle.start();
    try {
      const issue = await received;
      assert.equal(issue.message, "Route catalog startup has unavailable storage items. First failure at " + stage + " (read_failed).");
      assert.doesNotMatch(issue.message, /sensitive/);
      assert.equal(lifecycle.snapshot().lastErrorCode, "ROUTE_CATALOG_STARTUP_FAILED");
      assert.equal(lifecycle.snapshot().state, "degraded");
      assert.equal(lifecycle.catalog()?.startupFailureCount, 1);
      assert(!("storageError" in lifecycle.catalog()!));
      assert.doesNotMatch(JSON.stringify(lifecycle.snapshot()), /sensitive|read_failed|storageError/);
    } finally {
      await lifecycle.stop();
    }
    failing = false;
    const next = loader.attempt({ ...input, attemptToken: "next" }, () => {});
    const recovered = await next.result;
    assert.equal(recovered.startupFailureCount, 0);
    assert.equal(recovered.startupIncomplete, false);
    assert.equal(next.storageError, undefined);
  });
}
