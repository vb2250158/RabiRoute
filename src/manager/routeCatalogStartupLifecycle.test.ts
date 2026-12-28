import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ROUTE_CATALOG_STARTUP_ERROR_CODE,
  ROUTE_CATALOG_STARTUP_TIMEOUT_CODE,
  ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
  RouteCatalogOperationError,
  RouteCatalogStartupLifecycle,
  type RouteCatalogAttemptIdentity,
  type RouteCatalogStartupAttempt,
  type RouteCatalogStartupLifecycleSnapshot
} from "./routeCatalogStartupLifecycle.js";
import type {
  RouteCatalogSnapshot,
  RouteCatalogTransactionOperation
} from "./routeCatalogTransaction.js";
import { routeCatalogSnapshotIdentities } from "./routeCatalogIdentity.js";
import { StorageTerminationError } from "./boundedStorageStartup.js";

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitFor(
  predicate: () => boolean,
  message: string,
  timeoutMs = 2_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise<void>(resolve => setTimeout(resolve, 2));
  }
}

function catalog(
  identity: RouteCatalogAttemptIdentity,
  ids: readonly string[] = []
): RouteCatalogSnapshot {
  const content = {
    routeRoot: "C:\\route",
    rolesRoot: "C:\\roles",
    gateways: ids.map((id, index) => ({
      id,
      configName: id,
      gatewayPort: 20_000 + index
    })),
    personas: []
  };
  const identities = routeCatalogSnapshotIdentities(content);
  return Object.freeze({
    requestId: identity.requestId,
    attemptToken: identity.attemptToken,
    ...identities,
    ...content
  });
}

test("route mutation waits for asynchronous process reconciliation before publishing ready", async () => {
  const applied = deferred<void>();
  let applying = false;
  const lifecycle = new RouteCatalogStartupLifecycle({
    async apply() { applying = true; await applied.promise; },
    attemptFactory(_operation, identity) { return { result: Promise.resolve(catalog(identity)), async cancel() {} }; }
  });
  lifecycle.start();
  await waitFor(() => applying, "apply was not invoked");
  assert.equal(lifecycle.snapshot().state, "running");
  applied.resolve();
  await waitFor(() => lifecycle.snapshot().state === "ready", "reconciliation never completed");
  await lifecycle.stop();
});

test("route catalog failure degrades, retries one confirmed-exit child, applies, then becomes ready", async () => {
  const second = deferred<RouteCatalogSnapshot>();
  const statuses: RouteCatalogStartupLifecycleSnapshot[] = [];
  const failures: Error[] = [];
  const events: string[] = [];
  let attempts = 0;
  let cancels = 0;
  let secondIdentity: RouteCatalogAttemptIdentity | undefined;
  const lifecycle = new RouteCatalogStartupLifecycle({
    retryBaseMs: 5,
    retryMaxMs: 5,
    maxAttempts: 3,
    apply(snapshot) {
      events.push(`apply:${snapshot.gateways.length}`);
    },
    onStatus: status => statuses.push(status),
    onFailure: error => failures.push(error),
    attemptFactory(_operation, identity): RouteCatalogStartupAttempt {
      attempts += 1;
      if (attempts === 1) {
        return {
          pid: 101,
          result: Promise.reject(new Error("private \\server\\roles path")),
          async cancel() { cancels += 1; }
        };
      }
      secondIdentity = identity;
      return {
        pid: 102,
        result: second.promise,
        async cancel() { cancels += 1; }
      };
    }
  });
  lifecycle.onReady(() => { events.push("ready"); });

  lifecycle.start();
  await waitFor(
    () => lifecycle.snapshot().state === "running" && lifecycle.snapshot().attempt === 2,
    "route catalog retry did not start after confirmed child exit"
  );
  assert.ok(secondIdentity);
  second.resolve(catalog(secondIdentity, ["Rabi"]));
  await waitFor(() => lifecycle.snapshot().state === "ready", "route catalog did not become ready");

  assert.equal(attempts, 2);
  assert.equal(cancels, 1);
  assert.deepEqual(events, ["apply:1", "ready"]);
  assert.equal(failures.length, 1);
  assert.match(failures[0].message, /private/);
  assert.deepEqual(statuses.map(status => status.state), ["running", "degraded", "running", "ready"]);
  assert.equal(statuses[1].lastErrorCode, ROUTE_CATALOG_STARTUP_ERROR_CODE);
  assert.equal(JSON.stringify(statuses[1]).includes("server"), false);
});

test("attempt timeout waits for confirmed termination before retry and never overlaps replacements", async () => {
  const cancelled = deferred<void>();
  const never = deferred<RouteCatalogSnapshot>();
  let attempts = 0;
  let cancelCalls = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    attemptTimeoutMs: 10,
    retryBaseMs: 5,
    retryMaxMs: 5,
    apply() {},
    attemptFactory(_operation, identity) {
      attempts += 1;
      if (attempts === 1) {
        return {
          pid: 201,
          result: never.promise,
          cancel() {
            cancelCalls += 1;
            return cancelled.promise;
          }
        };
      }
      return {
        pid: 202,
        result: Promise.resolve(catalog(identity, ["retry"])),
        async cancel() {}
      };
    }
  });

  lifecycle.start();
  await waitFor(() => cancelCalls === 1, "timed out route catalog child was not terminated");
  await new Promise<void>(resolve => setTimeout(resolve, 25));
  assert.equal(attempts, 1, "replacement child started before previous child exit confirmation");
  cancelled.resolve();
  await waitFor(() => lifecycle.snapshot().state === "ready", "retry did not recover after termination confirmation");
  assert.equal(attempts, 2);
  assert.ok(lifecycle.snapshot().attempt >= 2);
});

test("unconfirmed termination blocks retry and stop remains failed with the child pid until late exit", async () => {
  const lateExit = deferred<RouteCatalogSnapshot>();
  let closed = false;
  let attempts = 0;
  let cancels = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    attemptTimeoutMs: 10,
    retryBaseMs: 5,
    retryMaxMs: 5,
    apply() {},
    attemptFactory() {
      attempts += 1;
      return {
        pid: 301,
        result: lateExit.promise,
        cancel() {
          cancels += 1;
          if (closed) return Promise.resolve();
          return Promise.reject(new Error("termination not confirmed"));
        }
      };
    }
  });

  lifecycle.start();
  await waitFor(
    () => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
    "unconfirmed termination did not hard-block the lifecycle"
  );
  await new Promise<void>(resolve => setTimeout(resolve, 25));
  assert.equal(attempts, 1);
  assert.equal(lifecycle.snapshot().childPid, 301);
  assert.equal(lifecycle.snapshot().nextRetryAt, undefined);

  const priorCancels = cancels;
  const [first, concurrent] = await Promise.allSettled([lifecycle.stop(), lifecycle.stop()]);
  assert.equal(first.status, "rejected");
  assert.equal(concurrent.status, "rejected");
  assert.match(String(first.reason), /termination not confirmed/);
  assert.strictEqual(concurrent.reason, first.reason);
  assert.equal(cancels, priorCancels + 1);
  assert.equal(lifecycle.snapshot().state, "degraded");
  assert.equal(lifecycle.snapshot().childPid, 301);
  assert.ok(cancels >= 2);

  closed = true;
  lateExit.reject(new Error("child finally closed"));
  await waitFor(() => lifecycle.snapshot().childPid === undefined, "late child exit was not observed");
  await lifecycle.stop();
  assert.equal(lifecycle.snapshot().state, "stopped");
});

test("late storage exit does not replay writes or mutation lookups", async () => {
  for (const write of [true, false]) {
    const late = deferred<RouteCatalogSnapshot>();
    let closed = false;
    const operations: string[] = [];
    const lifecycle = new RouteCatalogStartupLifecycle({
      attemptTimeoutMs: 20, retryBaseMs: 5, retryMaxMs: 5,
      apply() {},
      attemptFactory(operation, identity) {
        operations.push(operation.kind);
        if (operations.length === 2) return {
          pid: 303,
          result: late.promise,
          async cancel() { if (!closed) throw new StorageTerminationError(); }
        };
        return { result: Promise.resolve(catalog(identity)), async cancel() {} };
      }
    });
    lifecycle.start();
    try {
      await waitFor(() => lifecycle.snapshot().state === "ready", "capture failed");
      const request = write ? lifecycle.upsert({ id: "saved", gatewayPort: 23001 }) : lifecycle.resolveMutation("probe");
      const rejected = assert.rejects(request, StorageTerminationError);
      await waitFor(() => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
        "operation was not blocked");
      await rejected;
      closed = true;
      late.reject(new Error("closed"));
      await waitFor(() => lifecycle.snapshot().childPid === undefined, "exit not observed");
      await new Promise<void>(resolve => setTimeout(resolve, 30));
      assert.deepEqual(operations, ["capture", write ? "upsert" : "capture"]);
      assert.equal(lifecycle.snapshot().nextRetryAt, undefined);
    } finally {
      closed = true;
      await lifecycle.stop();
    }
  }
});

test("late storage exit allows an explicit save to supersede background capture backoff", async () => {
  const late = deferred<RouteCatalogSnapshot>();
  let closed = false;
  const operations: string[] = [];
  const lifecycle = new RouteCatalogStartupLifecycle({
    attemptTimeoutMs: 15, retryBaseMs: 100, retryMaxMs: 100,
    apply() {},
    attemptFactory(operation, identity) {
      operations.push(operation.kind);
      if (operations.length === 1) return {
        result: late.promise,
        async cancel() { if (!closed) throw new StorageTerminationError(); }
      };
      return { result: Promise.resolve(catalog(identity, ["saved"])), async cancel() {} };
    }
  });
  lifecycle.start();
  try {
    await waitFor(() => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
      "capture was not blocked");
    closed = true;
    late.reject(new Error("closed"));
    await waitFor(() => Boolean(lifecycle.snapshot().nextRetryAt), "recovery was not scheduled");
    const saved = await lifecycle.upsert({ id: "saved", gatewayPort: 23001 });
    assert.equal(saved.gateways[0]?.id, "saved");
    await new Promise<void>(resolve => setTimeout(resolve, 120));
    assert.deepEqual(operations, ["capture", "upsert"]);
  } finally {
    closed = true;
    await lifecycle.stop();
  }
});

test("catalog recovery survives an unsuccessful save without replaying it", async () => {
  for (const scenario of ["conflict", "exhausted", "late-save", "explicit-unblock"]) {
    const late = deferred<RouteCatalogSnapshot>();
    const save = deferred<RouteCatalogSnapshot>();
    let closed = false, saveClosed = false;
    const operations: string[] = [];
    const lifecycle = new RouteCatalogStartupLifecycle({
      attemptTimeoutMs: 25, retryBaseMs: 40, retryMaxMs: 40, maxAttempts: 1,
      apply() {},
      attemptFactory(operation, identity) {
        operations.push(operation.kind);
        if (operations.length === 1) return {
          result: late.promise,
          async cancel() { if (!closed) throw new StorageTerminationError(); }
        };
        if (operation.kind === "upsert") {
          if (scenario === "late-save") return {
            result: save.promise,
            async cancel() { if (!saveClosed) throw new StorageTerminationError(); }
          };
          const failure = scenario === "exhausted" ? new Error("write failed")
            : new RouteCatalogOperationError("ROUTE_CATALOG_REVISION_CONFLICT", "catalog changed");
          return { result: Promise.reject(failure), async cancel() {} };
        }
        return { result: Promise.resolve(catalog(identity, ["recovered"])), async cancel() {} };
      }
    });
    lifecycle.start();
    try {
      await waitFor(() => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
        "capture was not blocked");
      closed = true;
      if (scenario !== "explicit-unblock") {
        late.reject(new Error("closed"));
        await waitFor(() => Boolean(lifecycle.snapshot().nextRetryAt), "recovery was not scheduled");
      }
      const rejected = assert.rejects(lifecycle.upsert({ id: "stale", gatewayPort: 23001 }, "old"),
        scenario === "late-save" ? StorageTerminationError : /catalog changed|write failed/);
      if (scenario === "late-save") {
        await waitFor(() => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
          "save was not blocked");
        assert.equal(lifecycle.snapshot().nextRetryAt, undefined);
        saveClosed = true;
        save.reject(new Error("save closed"));
      }
      await rejected;
      if (scenario === "explicit-unblock") late.reject(new Error("closed"));
      await waitFor(() => lifecycle.snapshot().state === "ready", "failed save lost capture: " + scenario);
      assert.deepEqual(operations, ["capture", "upsert", "capture"]);
      assert.equal(lifecycle.catalog()?.gateways[0]?.id, "recovered");
    } finally {
      closed = saveClosed = true;
      await lifecycle.stop();
    }
  }
});

test("a committed save retries its application through the original receipt without another write", async () => {
  const operations: RouteCatalogTransactionOperation[] = [];
  const applications: string[] = [];
  const lifecycle = new RouteCatalogStartupLifecycle({
    retryBaseMs: 5, retryMaxMs: 5, maxAttempts: 2,
    apply(_snapshot, context) {
      applications.push([context.kind, context.operationId, context.resolveOperationId].join("/"));
      if (applications.length === 1) throw new Error("endpoint temporarily unavailable");
    },
    attemptFactory(operation, identity) {
      operations.push(operation);
      const snapshot = catalog(identity, ["saved"]);
      return {
        result: Promise.resolve(operation.kind === "capture"
          ? { ...snapshot, resolvedMutation: { operationId: "save", state: "committed" as const } }
          : snapshot),
        async cancel() {}
      };
    }
  });
  try {
    const saved = lifecycle.upsert({ id: "saved", gatewayPort: 23001 }, undefined, "save");
    await waitFor(() => operations.length >= 2, "catalog application was not retried");
    const snapshot = await saved;
    assert.deepEqual(operations.map(item => item.kind), ["upsert", "capture"]);
    assert.deepEqual(operations[1], { kind: "capture", resolveOperationId: "save" });
    assert.deepEqual(applications, ["upsert/save/", "upsert/save/"]);
    assert.equal(snapshot.resolvedMutation, undefined);
    assert.equal(lifecycle.snapshot().state, "ready");
  } finally { await lifecycle.stop(); }
});

test("an unverified save never applies another revision under the original operation", async () => {
  for (const failure of ["absent", "different-id", "changed", "exhausted"]) {
    const operations: string[] = [];
    const applications: string[] = [];
    const lifecycle = new RouteCatalogStartupLifecycle({
      retryBaseMs: 5, retryMaxMs: 5, maxAttempts: 2,
      apply(snapshot, context) {
        applications.push(context.kind + "/" + snapshot.gateways[0]?.id);
        if (context.kind === "upsert") throw new Error("apply unavailable");
      },
      attemptFactory(operation, identity) {
        operations.push(operation.kind);
        const readback = operation.kind === "capture" && operation.resolveOperationId;
        const current = catalog(identity, [operation.kind === "capture" && (!readback || failure === "changed") ? "current" : "saved"]);
        const snapshot: RouteCatalogSnapshot = readback ? {
          ...current,
          resolvedMutation: {
            operationId: failure === "different-id" ? "other" : "save",
            state: failure === "absent" ? "not_committed" : "committed"
          }
        } : current;
        return { result: Promise.resolve(snapshot), async cancel() {} };
      }
    });
    lifecycle.start();
    try {
      await waitFor(() => lifecycle.snapshot().state === "ready", "initial catalog failed");
      const failed = assert.rejects(lifecycle.upsert({ id: "saved", gatewayPort: 23001 }, undefined, "save"));
      await waitFor(() => operations.length >= 3, "missing application retry");
      await failed;
      assert.deepEqual(operations.slice(0, 3), ["capture", "upsert", "capture"], failure);
      await waitFor(() => lifecycle.snapshot().state === "ready", "current catalog was not recovered");
      assert.deepEqual(operations, ["capture", "upsert", "capture", "capture"]);
      assert.deepEqual(applications, failure === "exhausted"
        ? ["capture/current", "upsert/saved", "upsert/saved", "capture/current"]
        : ["capture/current", "upsert/saved", "capture/current"]);
    } finally { await lifecycle.stop(); }
  }
});

test("a write without a reply may retry only on its original storage roots", async () => {
  for (const change of ["none", "routes", "roles"]) {
    let lost = false;
    const dispatched: string[] = [];
    const lifecycle = new RouteCatalogStartupLifecycle({
      retryBaseMs: 5, retryMaxMs: 5, maxAttempts: 2,
      input: () => ({
        rootDir: "C:\\test", managerPort: 19000, readOnly: false,
        routeRoot: lost && change === "routes" ? "C:\\other" : "C:\\route",
        rolesRoot: lost && change === "roles" ? "C:\\other" : "C:\\roles"
      }),
      apply() {},
      attemptFactory(operation, identity) {
        dispatched.push(operation.kind === "capture" ? "capture" : identity.operationId);
        if (!lost && operation.kind === "upsert") {
          lost = true;
          return { result: Promise.reject(new Error("child closed without replying")), async cancel() {} };
        }
        return { result: Promise.resolve(catalog(identity)), async cancel() {} };
      }
    });
    lifecycle.start();
    try {
      await waitFor(() => lifecycle.snapshot().state === "ready", "startup failed");
      const outcome = lifecycle.upsert({ id: "route", gatewayPort: 23001 }, undefined, "save")
        .then(() => "saved", () => "failed");
      await waitFor(() => dispatched.length >= 3, "missing retry or recovery");
      assert.equal(await outcome, change === "none" ? "saved" : "failed", change);
      assert.deepEqual(dispatched, ["capture", "save", change === "none" ? "save" : "capture"]);
      assert.equal(lifecycle.snapshot().state, "ready");
    } finally { await lifecycle.stop(); }
  }
});

test("catalog recovery serializes a save queued during asynchronous application", async () => {
  const applying = deferred<void>();
  const attempts: string[] = [];
  let waiting = false;
  const lifecycle = new RouteCatalogStartupLifecycle({
    async apply(snapshot) {
      if (snapshot.gateways[0]?.id === "first") {
        waiting = true;
        await applying.promise;
      }
    },
    attemptFactory(operation, identity) {
      const id = operation.kind === "upsert" ? operation.definition.id : "startup";
      attempts.push(id);
      return { result: Promise.resolve(catalog(identity, [id])), async cancel() {} };
    }
  });
  lifecycle.start();
  try {
    await waitFor(() => lifecycle.snapshot().state === "ready", "capture failed");
    const first = lifecycle.upsert({ id: "first", gatewayPort: 23001 });
    await waitFor(() => waiting, "save did not begin applying");
    const second = lifecycle.upsert({ id: "second", gatewayPort: 23002 });
    const pending = [...attempts];
    applying.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(pending, ["startup", "first"]);
    assert.deepEqual(attempts, ["startup", "first", "second"]);
    assert.equal(lifecycle.catalog()?.gateways[0]?.id, "second");
  } finally {
    applying.resolve();
    await lifecycle.stop();
  }
});

test("catalog recovery stop waits for application and cancels queued writes", async () => {
  const pending = deferred<void>();
  let entered = false;
  const attempts: string[] = [];
  const lifecycle = new RouteCatalogStartupLifecycle({
    async apply() { entered = true; await pending.promise; },
    attemptFactory(operation, identity) {
      attempts.push(operation.kind);
      return { result: Promise.resolve(catalog(identity)), async cancel() {} };
    }
  });
  lifecycle.start();
  await waitFor(() => entered, "capture was not applied");
  const rejected = assert.rejects(lifecycle.upsert({ id: "queued", gatewayPort: 23002 }), /stopped/);
  const stopping = lifecycle.stop();
  await rejected;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(lifecycle.snapshot().state, "stopping");
  pending.resolve();
  await stopping;
  assert.deepEqual(attempts, ["capture"]);
  assert.equal(lifecycle.snapshot().state, "stopped");
});

test("a blocked catalog rechecks child closure before accepting a later save", async () => {
  let closed = false;
  let attempts = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    retryBaseMs: 5,
    retryMaxMs: 5,
    apply() {},
    attemptFactory(_operation, identity) {
      attempts += 1;
      if (attempts === 1) return {
        result: Promise.reject(new StorageTerminationError()),
        async cancel() { if (!closed) throw new StorageTerminationError(); }
      };
      return { result: Promise.resolve(catalog(identity, ["saved"])), async cancel() {} };
    }
  });
  lifecycle.start();
  await waitFor(() => lifecycle.snapshot().lastErrorCode === ROUTE_CATALOG_TERMINATION_UNCONFIRMED_CODE,
    "catalog was not blocked");
  await assert.rejects(lifecycle.upsert({ id: "saved", gatewayPort: 23001 }), /termination|blocked/);
  assert.equal(attempts, 1, "save started before child closure was confirmed");
  closed = true;
  const saved = await lifecycle.upsert({ id: "saved", gatewayPort: 23001 });
  assert.equal(saved.gateways[0]?.id, "saved");
  assert.equal(attempts, 2, "recovery replayed the failed operation");
  assert.equal(lifecycle.snapshot().state, "ready");
  await lifecycle.stop();
});

test("a cleanup that subsequently confirms closure does not permanently block the catalog", async () => {
  let attempts = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    retryBaseMs: 5,
    retryMaxMs: 5,
    apply() {},
    attemptFactory(_operation, identity) {
      attempts += 1;
      return attempts === 1
        ? { result: Promise.reject(new StorageTerminationError()), async cancel() {} }
        : { result: Promise.resolve(catalog(identity)), async cancel() {} };
    }
  });
  lifecycle.start();
  try {
    await waitFor(() => lifecycle.snapshot().state === "ready", "confirmed closure left the catalog locked");
    assert.equal(attempts, 2);
  } finally { await lifecycle.stop(); }
});

test("stop shares one stopFlight, awaits cancellation, and fences a late successful result", async () => {
  const result = deferred<RouteCatalogSnapshot>();
  const cancelled = deferred<void>();
  let identity: RouteCatalogAttemptIdentity | undefined;
  let applies = 0;
  let cancels = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    apply() { applies += 1; },
    attemptFactory(_operation, attemptIdentity) {
      identity = attemptIdentity;
      return {
        pid: 401,
        result: result.promise,
        cancel() {
          cancels += 1;
          return cancelled.promise;
        }
      };
    }
  });
  lifecycle.start();
  await waitFor(() => lifecycle.snapshot().state === "running", "route catalog child did not start");

  // Runtime instrumentation can wrap the promises. Both callers must still share one cancellation.
  let stopped = 0;
  const stop = () => lifecycle.stop().then(() => { stopped += 1; });
  const both = Promise.all([stop(), stop()]);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(cancels, 1);
    assert.equal(stopped, 0);
  } finally {
    cancelled.resolve();
    await both;
  }
  assert.equal(cancels, 1);
  assert.equal(stopped, 2);
  assert.ok(identity);
  result.resolve(catalog(identity, ["late"]));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(applies, 0);
  assert.equal(lifecycle.snapshot().state, "stopped");
});

test("a direct stop cancellation failure keeps the pid until late close, then a second stop succeeds", async () => {
  const lateClose = deferred<RouteCatalogSnapshot>();
  let closed = false;
  let cancels = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    apply() {},
    attemptFactory() {
      return {
        pid: 451,
        result: lateClose.promise,
        cancel() {
          cancels += 1;
          if (closed) return Promise.resolve();
          return Promise.reject(new Error("direct stop could not confirm child exit"));
        }
      };
    }
  });
  lifecycle.start();
  await waitFor(() => lifecycle.snapshot().state === "running", "route catalog child did not start");

  await assert.rejects(lifecycle.stop(), /could not confirm child exit/);
  assert.equal(lifecycle.snapshot().state, "degraded");
  assert.equal(lifecycle.snapshot().childPid, 451);
  assert.equal(cancels, 1);

  closed = true;
  lateClose.reject(new Error("child closed after cancellation deadline"));
  await waitFor(() => lifecycle.snapshot().childPid === undefined, "late direct-stop close did not clear pid");
  await lifecycle.stop();
  assert.equal(lifecycle.snapshot().state, "stopped");
});

test("route catalog queue is bounded across the active attempt and waiting mutations", async () => {
  const active = deferred<RouteCatalogSnapshot>();
  const queuedAttempt = deferred<RouteCatalogSnapshot>();
  let activeIdentity: RouteCatalogAttemptIdentity | undefined;
  let attempts = 0;
  const lifecycle = new RouteCatalogStartupLifecycle({
    maxPending: 2,
    apply() {},
    attemptFactory(_operation, identity) {
      attempts += 1;
      activeIdentity = identity;
      return { result: attempts === 1 ? active.promise : queuedAttempt.promise, async cancel() {} };
    }
  });
  lifecycle.start();
  await waitFor(() => lifecycle.snapshot().state === "running", "route catalog capture did not start");
  const queued = lifecycle.upsert({ id: "B", configName: "B", gatewayPort: 20_002 });
  await assert.rejects(
    lifecycle.upsert({ id: "C", configName: "C", gatewayPort: 20_003 }),
    (error: unknown) => (error as { code?: unknown }).code === "ROUTE_CATALOG_BUSY"
  );
  assert.ok(activeIdentity);
  active.resolve(catalog(activeIdentity, ["A"]));
  await waitFor(() => attempts === 2, "queued mutation did not start");
  await lifecycle.stop();
  await assert.rejects(queued, /stopped/);
});

test("startup capture and concurrent mutations are strictly serialized and each apply carries its own echo fence", async () => {
  const attempts: Array<{
    operation: RouteCatalogTransactionOperation;
    identity: RouteCatalogAttemptIdentity;
    completion: ReturnType<typeof deferred<RouteCatalogSnapshot>>;
  }> = [];
  const applied: string[][] = [];
  const lifecycle = new RouteCatalogStartupLifecycle({
    apply(snapshot) {
      applied.push(snapshot.gateways.map(item => item.id));
    },
    attemptFactory(operation, identity) {
      const completion = deferred<RouteCatalogSnapshot>();
      attempts.push({ operation, identity, completion });
      return { result: completion.promise, async cancel() {} };
    }
  });

  lifecycle.start();
  const firstMutation = lifecycle.upsert({ id: "B", configName: "B", gatewayPort: 20_002 });
  const secondMutation = lifecycle.upsert({ id: "C", configName: "C", gatewayPort: 20_003 });
  await waitFor(() => attempts.length === 1, "startup capture did not start");
  assert.equal(attempts[0].operation.kind, "capture");
  attempts[0].completion.resolve(catalog(attempts[0].identity, ["A"]));
  await waitFor(() => attempts.length === 2, "queued mutation did not start after capture closed");
  assert.equal(attempts[1].operation.kind, "upsert");
  attempts[1].completion.resolve(catalog(attempts[1].identity, ["A", "B"]));
  await firstMutation;
  await waitFor(() => attempts.length === 3, "second queued mutation overlapped or did not start");
  assert.equal(attempts[2].operation.kind, "upsert");
  attempts[2].completion.resolve(catalog(attempts[2].identity, ["A", "B", "C"]));
  await secondMutation;

  assert.equal(attempts.length, 3);
  assert.notEqual(attempts[0].identity.attemptToken, attempts[1].identity.attemptToken);
  assert.notEqual(attempts[1].identity.attemptToken, attempts[2].identity.attemptToken);
  assert.deepEqual(applied, [["A"], ["A", "B"], ["A", "B", "C"]]);
});

const managerSource = new URL("../../src/manager/", import.meta.url);

test("Manager publishes fenced READY before route catalog recovery and gates HTTP until a snapshot is installed", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("./controlPlaneRoutes.ts", managerSource)), "utf8");
  const desktopSource = fs.readFileSync(fileURLToPath(new URL("../plugins/io.rabiroute.manager.desktop/src/manager/desktopControlRoutes.ts", managerSource)), "utf8");
  const desktopPluginSource = fs.readFileSync(fileURLToPath(new URL(
    "../plugins/io.rabiroute.manager.desktop/manager.mjs",
    managerSource
  )), "utf8");
  const routeControlPluginSource = fs.readFileSync(fileURLToPath(new URL(
    "../plugins/io.rabiroute.manager.route-control/manager.mjs",
    managerSource
  )), "utf8");
  const routeControlOperationsSource = fs.readFileSync(fileURLToPath(new URL("../plugins/io.rabiroute.manager.route-control/src/manager/rabiApiOperations.ts", managerSource)), "utf8");
  const managerConfigurationSource = fs.readFileSync(fileURLToPath(new URL("../plugins/io.rabiroute.manager.route-control/src/manager/rabiApi.ts", managerSource)), "utf8");
  const roleInfoSource = fs.readFileSync(fileURLToPath(new URL("./roleInfoPayload.ts", managerSource)), "utf8");
  const personaMessagingSource = fs.readFileSync(fileURLToPath(new URL("../plugins/io.rabiroute.manager.persona/src/manager/personaMessagingRoutes.ts", managerSource)), "utf8");
  const speechSource = fs.readFileSync(fileURLToPath(new URL("../plugins/io.rabiroute.manager.speech/src/manager/speechControl.ts", managerSource)), "utf8");
  const transactionSource = fs.readFileSync(fileURLToPath(new URL("./routeCatalogTransaction.ts", managerSource)), "utf8");
  const startManagerSource = source.slice(source.indexOf("export async function startManager"));
  const readyIndex = startManagerSource.indexOf("console.log(managerReadyLine({");
  const routeCatalogStartIndex = startManagerSource.indexOf("routeCatalogStartupLifecycle.start();");

  assert.ok(readyIndex >= 0, "Manager structured READY publication is missing");
  assert.ok(routeCatalogStartIndex > readyIndex, "route catalog recovery must start only after fenced Manager READY");
  assert.match(source, /routeCatalogStartupUnavailable\([\s\S]*?routeCatalogStartupLifecycle\.snapshot\(\)[\s\S]*?\)/);
  assert.match(source, /response\.setHeader\("cache-control", "no-store"\)/);
  assert.match(source, /response\.setHeader\("retry-after", String\(routeCatalogRejection\.retryAfterSeconds\)\)/);
  const syncRunningGatewaysSource = source.slice(
    source.indexOf("function syncRunningGateways"),
    source.indexOf("async function reloadChangedConfig")
  );
  const startGatewayRuntimeSource = source.slice(
    source.indexOf("function startGatewayRuntime"),
    source.indexOf("function stopGatewayRuntime")
  );
  assert.doesNotMatch(syncRunningGatewaysSource, /planStorageStartupStatus/);
  assert.doesNotMatch(syncRunningGatewaysSource, /roleKnowledgeCatalogsReady/);
  assert.doesNotMatch(startGatewayRuntimeSource, /planStorageStartupStatus/);
  const routeCatalogReadyHandler = startManagerSource.slice(
    startManagerSource.indexOf("routeCatalogStartupLifecycle.onReady"),
    startManagerSource.indexOf("const lanDiscoveryEnabled")
  );
  assert.match(routeCatalogReadyHandler, /syncRunningGateways\(\);[\s\S]*?startPlanDependentBackground\(\)/);
  assert.match(source, /roleKnowledgeCatalogsReady = await prewarmRolePlanCatalogs\(\);/);
  assert.equal(source.includes("readConfigAsync"), false);
  assert.equal(source.includes("loadRuntimesAsync"), false);
  const voiceAssistantPort = startManagerSource.indexOf("const voiceAssistantHostPort =");
  const afterVoiceAssistantPort = startManagerSource.indexOf("subscribeWakePersonas(", voiceAssistantPort);
  assert.ok(voiceAssistantPort >= 0 && afterVoiceAssistantPort > voiceAssistantPort);
  const startupWithoutWakeAliasLookup = startManagerSource.slice(0, voiceAssistantPort) + startManagerSource.slice(afterVoiceAssistantPort);
  assert.doesNotMatch(startupWithoutWakeAliasLookup, /configRepository\.readRoleMessageConfigAsync/);
  assert.match(source, /input:\s*\(\) => \(\{[\s\S]*?routeRoot:\s*managerRouteRoot\(\),[\s\S]*?rolesRoot:\s*managerRolesRoot\(\),[\s\S]*?readOnly: managerReadOnly/);
  assert.match(source, /apply: applyRouteCatalogSnapshot/);
  assert.match(source, /await routeCatalogLifecycle\.recapture\(\)/);
  assert.match(source, /withRoleBindings\(normalized\.gateways, \(\) => requireRouteCatalogLifecycle\(\)\.replace\(normalized, expectedContentHash, operationId\)\)/);
  assert.match(source, /withRoleBindings\(\[normalized\], \(\) => requireRouteCatalogLifecycle\(\)\.upsert\(normalized, hash, operationId, id\)\)/);
  assert.match(source, /await requireRouteCatalogLifecycle\(\)\.remove\(configName, expectedContentHash, operationId\)/);
  assert.match(source, /await requireRouteCatalogLifecycle\(\)\.ensurePersona\(roleId\)/);
  assert.match(source, /await requireRouteCatalogLifecycle\(\)\.ensureRoleFile\(roleId, roleFile\)/);
  assert.match(source, /await requireRouteCatalogLifecycle\(\)\.ensureRoleFolder\(roleId, subfolder\)/);
  assert.match(source, /contentHash: snapshot\.routeConfigHash/);
  assert.match(transactionSource, /expected !== snapshot\.routeConfigHash/);
  assert.match(transactionSource, /presentationHash/);
  assert.doesNotMatch(desktopSource, /node:fs|writeFileSync|mkdirSync|existsSync/);
  assert.match(desktopSource, /await context\.ensurePersonaConfigFile\(safeRoleId\)/);
  assert.match(desktopSource, /await context\.writeAdapterConfigFile\(route\)/);
  assert.match(desktopPluginSource, /ensureRoleFile: runtime\.ensureRoleFile/);
  assert.match(routeControlPluginSource, /await shared\.prepareModules\(hostModules\)/);
  assert.match(routeControlPluginSource, /createImplementation\(shared\)\.createOwnedRuntime\(shared,\s*context\.lifecycle\.signal,\s*bridgeId\s*=>\s*http\.publishManagerEvent\("plugin_event",\s*\{[\s\S]*?name:\s*"android\.adb\.install\.changed",\s*data:\s*\{\s*bridgeId\s*\}/);
  assert.match(routeControlPluginSource, /registerOperationsAsync\(context\.identity\.instanceId,\s*runtime\.createRabiControlOperations\(\), context\.lifecycle\.signal\)/);
  const routeControlRuntimeSource = fs.readFileSync(new URL("../plugins/io.rabiroute.manager.route-control/hostRuntime.mjs", managerSource), "utf8");
  assert.match(routeControlRuntimeSource, /createRabiControlOperations:\s*\(\) => createRabiControlOperations\([\s\S]*?readManagerConfig: ports\.readManagerConfig,[\s\S]*?writeManagerConfig: ports\.writeManagerConfig,[\s\S]*?ensureDataDirs: ports\.ensureDataDirs/);
  for (const name of ["readManagerConfig", "writeManagerConfig", "ensureDataDirs"]) assert.ok(source.includes(`get ${name}() { return ${name}; }`), `${name} retains its original host owner`);
  assert.match(routeControlOperationsSource, /createManagerConfigurationOwner\(managerConfig\)/);
  assert.match(routeControlOperationsSource, /await configuration\.update\(input\.body as any, guard\)/);
  const managerConfigurationOwnerSource = managerConfigurationSource.slice(managerConfigurationSource.indexOf("export function createManagerConfigurationOwner"));
  assert.match(managerConfigurationOwnerSource, /ctx\.writeManagerConfig\(config\);[\s\S]*?await ctx\.ensureDataDirs\(\)/);
  assert.doesNotMatch(roleInfoSource, /node:fs|PersonaCatalog|readFileSync|readdirSync|statSync|existsSync/);
  assert.doesNotMatch(personaMessagingSource, /PersonaCatalog|catalog\.list|readdirSync|readFileSync|statSync|existsSync/);
  const speechPersonaSource = speechSource.slice(
    speechSource.indexOf("  personas():"),
    speechSource.indexOf("  async playbackStatus")
  );
  assert.doesNotMatch(speechPersonaSource, /fs\.|path\.|readdirSync|readFileSync|statSync|existsSync/);
  assert.equal(
    source.match(/memoryConsolidationScheduler\?\.start\(\)/g)?.length,
    1,
    "memory scheduler must have one plan+route-gated start owner"
  );
  const gatedStart = source.indexOf("const startPlanDependentBackground");
  const memoryStart = source.indexOf("memoryConsolidationScheduler?.start()");
  const lifecycleSubscriptions = source.indexOf("planStorageStartupLifecycle.onReady", gatedStart);
  assert.ok(memoryStart > gatedStart && memoryStart < lifecycleSubscriptions);
});

test("route catalog child diagnostics remain opaque outside the child boundary", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("./routeCatalogStartupLifecycle.ts", managerSource)), "utf8");
  assert.doesNotMatch(source, /diagnosticTail|diagnostics=/);
  assert.doesNotMatch(source, /childResult\.error\b|reject\(processError\)/);
  assert.match(source, /diagnosticBytes/);
  assert.match(source, /Route catalog transaction failed\./);
});
