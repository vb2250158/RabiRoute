import assert from "node:assert/strict";
import test from "node:test";
import { PlanPageCatalogInitializingError, PlanPageCatalogLifecycle } from "./planPageCatalogLifecycle.js";

test("idle role owners release bounded capacity for new roles", async () => {
  let live = 0, peak = 0, stops = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 4, buildTimeoutMs: 10000,
    create: () => {
      live++;
      peak = Math.max(peak, live);
      return { prepare: async () => {}, query: async input => input,
        stop: async () => { live--; stops++; } };
    }
  });
  try {
    for (let index = 0; index < 12; index++) {
      assert.equal(await lifecycle.query(`role-${index}`, `page-${index}`), `page-${index}`);
    }
    assert.equal(peak, 4);
    assert.equal(stops, 8);
    assert.equal(await lifecycle.query("role-0", "reopened"), "reopened");
    assert.equal(peak, 4);
  } finally { await lifecycle.stop(); }
  assert.equal(live, 0);
});

test("idle eviction waits for actual termination and preserves admission under concurrency", async () => {
  let releaseStop!: () => void;
  let stopping!: () => void;
  const stopEntered = new Promise<void>(resolve => { stopping = resolve; });
  const stopped = new Promise<void>(resolve => { releaseStop = resolve; });
  let creates = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => {
      const generation = ++creates;
      return { prepare: async () => {}, query: async input => input,
        stop: async () => { if (generation === 1) { stopping(); await stopped; } } };
    }
  });
  try {
    await lifecycle.query("first", "page");
    const next = lifecycle.query("second", "next");
    await stopEntered;
    await assert.rejects(lifecycle.query("third", "page"), /CAPACITY/);
    assert.equal(creates, 1);
    releaseStop();
    assert.equal(await next, "next");
    assert.equal(creates, 2);
  } finally { releaseStop(); await lifecycle.stop(); }
});

test("cancelled active work is not evicted until its query actually settles", async () => {
  let finish!: (value: string) => void;
  let entered!: () => void;
  const running = new Promise<void>(resolve => { entered = resolve; });
  let stops = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => ({ prepare: async () => {},
      query: async input => {
        if (input !== "blocked") return input;
        entered(); return new Promise<string>(resolve => { finish = resolve; });
      }, stop: async () => { stops++; } })
  });
  try {
    const controller = new AbortController();
    const cancelled = assert.rejects(lifecycle.query("first", "blocked", controller.signal), /REQUEST_ABORTED/);
    await running;
    controller.abort();
    await cancelled;
    await assert.rejects(lifecycle.query("second", "page"), /CAPACITY/);
    assert.equal(stops, 0);
    finish("settled");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(await lifecycle.query("second", "page"), "page");
    assert.equal(stops, 1);
  } finally { finish?.("settled"); await lifecycle.stop(); }
});

test("ready-only requests share preparation and distinguish a real empty page", async () => {
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let creates = 0, prepares = 0, stops = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string[]>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => { creates++; return {
      prepare: async () => { prepares++; await barrier; },
      query: async () => [], stop: async () => { stops++; }
    }; }
  });
  try {
    await Promise.all(Array.from({ length: 20 }, () => assert.rejects(
      lifecycle.query("synthetic-role", "page", undefined, true), PlanPageCatalogInitializingError)));
    assert.equal(creates, 1);
    assert.equal(prepares, 1);
    assert.equal(stops, 0);
    await assert.rejects(lifecycle.query("other-role", "page", undefined, true), /PLAN_CATALOG_CAPACITY/);
    const controller = new AbortController();
    const cancelled = assert.rejects(lifecycle.query("synthetic-role", "page", controller.signal), /REQUEST_ABORTED/);
    controller.abort();
    await cancelled;
    const ready = lifecycle.prepare("synthetic-role");
    release();
    await ready;
    assert.deepEqual(await lifecycle.query("synthetic-role", "page", undefined, true), []);
    assert.equal(creates, 1);
    assert.equal(stops, 0);
  } finally { release(); await lifecycle.stop(); }
});

test("failed preparation is not initializing while termination is pending", async () => {
  let rejectBuild!: (error: Error) => void;
  let releaseStop!: () => void;
  let signalStop!: () => void;
  const build = new Promise<void>((_, reject) => { rejectBuild = reject; });
  const stopped = new Promise<void>(resolve => { releaseStop = resolve; });
  const stopping = new Promise<void>(resolve => { signalStop = resolve; });
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => ({ prepare: () => build, query: async x => x,
      stop: () => { signalStop(); return stopped; } })
  });
  const failure = new Error("synthetic build failure");
  const prepared = assert.rejects(lifecycle.prepare("synthetic-role"), error => error === failure);
  rejectBuild(failure);
  await stopping;
  try {
    await assert.rejects(lifecycle.query("synthetic-role", "page", undefined, true), error => error === failure);
  } finally { releaseStop(); await prepared; await lifecycle.stop(); }
});

test("request cancellation preserves shared role preparation", async () => {
  let resolvePreparation!: () => void;
  const preparation = {
    promise: new Promise<void>(resolve => { resolvePreparation = resolve; }),
    resolve: () => resolvePreparation()
  };
  let created = 0;
  let stopped = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => { created++; return {
      prepare: () => preparation.promise,
      query: async input => input,
      stop: async () => { stopped++; }
    }; }
  });
  const controller = new AbortController();
  const first = lifecycle.query("synthetic-role", "first", controller.signal);
  const firstRejected = assert.rejects(first, /REQUEST_ABORTED/);
  const second = lifecycle.query("synthetic-role", "second");
  controller.abort();
  await firstRejected;
  assert.equal(created, 1);
  assert.equal(stopped, 0);
  await assert.rejects(lifecycle.query("other-role", "third"), /CAPACITY/);
  preparation.resolve();
  assert.equal(await second, "second");
  await lifecycle.stop();
  await assert.rejects(lifecycle.query("synthetic-role", "fourth"), /STOPPED/);
});

test("cancelled running queries keep capacity until actual settlement", async () => {
  let resolveQuery!: (value: string) => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  let stops = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000, maxQueriesPerRole: 1,
    create: () => ({
      prepare: async () => {},
      query: () => { started(); return new Promise<string>(resolve => { resolveQuery = resolve; }); },
      stop: async () => { stops++; }
    })
  });
  const controller = new AbortController();
  const rejected = assert.rejects(lifecycle.query("synthetic-role", "first", controller.signal), /REQUEST_ABORTED/);
  await running;
  controller.abort();
  await rejected;
  await assert.rejects(lifecycle.query("synthetic-role", "second"), /QUERY_CAPACITY/);
  resolveQuery("done");
  await new Promise<void>(resolve => setImmediate(resolve));
  const stopping = lifecycle.stop();
  // Instrumented builds retain each caller lease with a distinct Promise;
  // idempotence belongs to the single underlying resource shutdown.
  await Promise.all([stopping, lifecycle.stop()]);
  assert.equal(stops, 1);
});

test("build timeout retains role capacity until owner termination is confirmed", async () => {
  let confirmStop!: () => void;
  let signalStopping!: () => void;
  const stopping = new Promise<void>(resolve => { signalStopping = resolve; });
  const stopped = new Promise<void>(resolve => { confirmStop = resolve; });
  let creates = 0;
  let stops = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 20,
    create: () => {
      creates++;
      return {
        prepare: () => new Promise(() => {}), query: async x => x,
        stop: () => { stops++; signalStopping(); return stopped; }
      };
    }
  });
  const rejected = assert.rejects(lifecycle.query("synthetic-role", "value"), /BUILD_TIMEOUT/);
  await stopping;
  await assert.rejects(lifecycle.query("other-role", "value"), /CAPACITY/);
  assert.equal(creates, 1);
  confirmStop();
  await rejected;
  await lifecycle.stop();
  assert.equal(stops, 1);
});

test("stop rejects a running request even when its owner query never settles", async () => {
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => ({
      prepare: async () => {},
      query: () => { started(); return new Promise(() => {}); },
      stop: async () => {}
    })
  });
  const rejected = assert.rejects(lifecycle.query("synthetic-role", "value"), /STOPPED/);
  await running;
  await lifecycle.stop();
  await rejected;
});

test("full invalidation discards late query output and rebuilds only after stop", async () => {
  let finish!: (value: string) => void;
  let entered!: () => void;
  const running = new Promise<void>(resolve => { entered = resolve; });
  let creates = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => {
      const generation = ++creates;
      return { prepare: async () => {}, stop: async () => {},
        query: async () => {
          if (generation > 1) return "new";
          entered();
          return new Promise<string>(resolve => { finish = resolve; });
        }
      };
    }
  });
  const rejected = assert.rejects(lifecycle.query("synthetic-role", "old"), /DIRTY/);
  await running;
  await lifecycle.invalidate("synthetic-role");
  finish("old");
  await rejected;
  assert.equal(await lifecycle.query("synthetic-role", "new"), "new");
  assert.equal(creates, 2);
  await lifecycle.stop();
});

test("stop settles a request whose preparation never returns", async () => {
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 1, buildTimeoutMs: 10000,
    create: () => ({ prepare: () => new Promise(() => {}), query: async x => x, stop: async () => {} })
  });
  const rejected = assert.rejects(lifecycle.query("synthetic-role", "value"), /STOPPED/);
  await lifecycle.stop();
  await rejected;
});


test("optional prepared queries never create a cold role or evict a busy owner", async () => {
  let creates = 0, releases!: () => void;
  const gate = new Promise<string>(resolve => { releases = () => resolve("settled"); });
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({ maxRoles: 1, maxQueriesPerRole: 32, buildTimeoutMs: 1000,
    create: () => { creates++; return { prepare: async () => {}, query: async input => input === "held" ? gate : input, stop: async () => {} }; } });
  try {
    assert.equal(lifecycle.tryQueryPrepared("cold", "one"), undefined); assert.equal(creates, 0);
    await lifecycle.prepare("warm");
    const held = lifecycle.tryQueryPrepared("warm", "held"); assert.ok(held);
    assert.equal(lifecycle.tryQueryPrepared("warm", "other"), undefined);
    assert.equal(lifecycle.tryQueryPrepared("new-role", "other"), undefined); assert.equal(creates, 1);
    releases(); assert.equal(await held, "settled");
    assert.equal(await lifecycle.tryQueryPrepared("warm", "again"), "again");
    await lifecycle.invalidate("warm"); assert.equal(lifecycle.tryQueryPrepared("warm", "after"), undefined); assert.equal(creates, 1);
  } finally { releases(); await lifecycle.stop(); }
});

test("concurrent reads for one cold role release only one idle catalog", async () => {
  let releaseStop!: () => void;
  const retiring = new Promise<void>(resolve => { releaseStop = resolve; });
  const stops: string[] = [], created: string[] = [];
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 4, buildTimeoutMs: 10000,
    create: role => {
      created.push(role);
      return { prepare: async () => {}, query: async input => input,
        stop: async () => { stops.push(role); await retiring; } };
    }
  });
  try {
    for (let i = 0; i < 4; i++) await lifecycle.prepare("warm-" + i);
    const reads = Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
      lifecycle.query("next", "read-" + i)));
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseStop();
    const results = await reads;
    assert.equal(stops.length, 1);
    assert.equal(created.length, 5);
    assert.deepEqual(results.map(item => item.status === "fulfilled" ? item.value : undefined),
      ["read-0", "read-1", "read-2", "read-3", "read-4"]);
    for (let i = 1; i < 4; i++) {
      assert.equal(await lifecycle.tryQueryPrepared("warm-" + i, "warm"), "warm");
    }
  } finally { releaseStop(); await lifecycle.stop(); }
});

test("failed retirement rejects all subscribers to one admission without disturbing other roles", async () => {
  const failure = new Error("retirement not confirmed");
  let attempt = 0;
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 2, buildTimeoutMs: 10000,
    create: () => ({ prepare: async () => {}, query: async item => item, stop: async () => {
      if (!attempt++) throw failure;
    } })
  });
  try {
    await lifecycle.prepare("first");
    await lifecycle.prepare("second");
    const calls = await Promise.allSettled([lifecycle.query("incoming", "A"), lifecycle.query("incoming", "B")]);
    assert.equal(calls.length, 2);
    assert(calls.every(call => call.status === "rejected" && call.reason === failure));
    assert.equal(attempt, 1);
    assert.equal(await lifecycle.tryQueryPrepared("second", "still resident"), "still resident");
  } finally { await lifecycle.stop(); }
});

test("a recent role stays resident across overflow while an older idle role is released", async () => {
  const stopped: string[] = [];
  const lifecycle = new PlanPageCatalogLifecycle<string, string>({
    maxRoles: 2, buildTimeoutMs: 10000,
    create: role => ({ prepare: async () => {}, query: async value => value, stop: async () => { stopped.push(role); } })
  });
  try {
    await lifecycle.prepare("first");
    await lifecycle.prepare("second");
    await lifecycle.query("first", "page", undefined, true);
    await lifecycle.prepare("third");
    assert.equal(stopped.length, 1);
    assert.ok(stopped[0].endsWith("second"));
    assert.equal(await lifecycle.tryQueryPrepared("first", "warm"), "warm");
    assert.equal(lifecycle.tryQueryPrepared("second", "cold"), undefined);
  } finally { await lifecycle.stop(); }
});
