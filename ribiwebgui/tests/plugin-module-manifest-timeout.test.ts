import assert from "node:assert/strict";
import { register } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { configureTimeouts, readTimeoutOverrides } from "../../src/shared/timeoutSettings";
import { installWebRuntime } from "../src/webRuntime";

register(new URL("./fixtures/web-module-lifecycle-loader.mjs", import.meta.url));
const { refreshWebPluginModules: refresh, disposeWebPluginModules: dispose, webPluginModulesPending: pending } =
  await import("../src/pluginModules");
const background = () => refresh({ initialization: "background" });
const descriptor = (id: string, revision: string) => ({
  id, rev: revision.repeat(64), pluginId: "test." + id, version: "1", resourceMode: "package",
  entryPath: "web/client.mjs", instances: [{ instanceId: id }]
});
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

type Read = { key: string; init?: RequestInit; timer: { ms: number; controller: AbortController }; body: boolean };
function fixture(t: TestContext) {
  const original = readTimeoutOverrides();
  configureTimeouts({});
  installWebRuntime({});
  const timers: Read["timer"][] = [], reads: Read[] = [], warnings: unknown[][] = [];
  const active = new Set<string>(), starts: string[] = [];
  const scope = globalThis as typeof globalThis & { __webModuleLifecycleTest?: unknown };
  const state = {
    catalog: [] as ReturnType<typeof descriptor>[],
    block: undefined as undefined | { key: string; phase: "headers" | "body"; gate: ReturnType<typeof gate> },
    fail: "", reads, starts, active, warnings
  };
  scope.__webModuleLifecycleTest = {
    activate(id: string, rev: string) {
      const key = id + rev[0];
      starts.push(key);
      if (state.fail === key) throw new Error("controlled activation failure");
      active.add(key);
      return () => { active.delete(key); };
    }
  };
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const controller = new AbortController();
    timers.push({ ms, controller });
    return controller.signal;
  });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/plugins/modules") return Response.json({ code: 0, data: { modules: state.catalog } });
    assert.ok(url.endsWith("/web/module.json"));
    const [, , , , id, rev] = url.split("/");
    const key = id! + rev![0];
    const read: Read = { key, init, timer: timers.at(-1)!, body: false };
    reads.push(read);
    const block = state.block?.key === key ? state.block : undefined;
    // Deliberately ignore signal: a late completion must not escape this intent.
    if (block?.phase === "headers") await block.gate.promise;
    const pluginId = "test." + id, version = "1";
    return { ok: true, async json() {
      read.body = true;
      if (block?.phase === "body") await block.gate.promise;
      return { schemaVersion: 1, pluginId, version, entry: "client.mjs", backend: { pluginId, version },
        styles: [], runtime: { abi: "rabi-web-runtime/1", imports: [] } };
    } } as Response;
  });
  t.after(async () => {
    state.block?.gate.release();
    await dispose();
    await turn();
    delete scope.__webModuleLifecycleTest;
    configureTimeouts(original);
  });
  return state;
}

for (const phase of ["headers", "body"] as const) {
  test("manifest deadline covers " + phase + " without replacing a working owner or retrying", async t => {
    const f = fixture(t);
    f.catalog = [descriptor("main", "a"), descriptor("other", "a")];
    await refresh();
    const limit = phase === "headers" ? 60_000 : 1234;
    if (phase === "body") configureTimeouts({ "webgui.plugins.read": limit });
    f.block = { key: "mainb", phase, gate: gate() };
    f.catalog[0] = descriptor("main", "b");
    const result = refresh().then(() => undefined, error => error);
    await turn();
    const read = f.reads.at(-1)!;
    assert.equal(read.key, "mainb");
    assert.equal(read.init?.cache, "force-cache");
    assert.equal(read.body, phase === "body");
    assert.equal(read.init?.signal?.aborted, false);
    assert.equal(read.timer.ms, limit);
    assert.equal(pending(), true);
    configureTimeouts({ "webgui.plugins.read": 9234 });
    await background();
    assert.equal(f.reads.length, 3);
    assert.equal(read.init?.signal?.aborted, false);
    read.timer.controller.abort(new DOMException("fixture timeout", "TimeoutError"));
    await turn();
    assert.equal(pending(), false);
    const failure = await result;
    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors[0].name, "TimeoutError");
    assert.deepEqual([...f.active].sort(), ["maina", "othera"]);
    assert.equal(f.warnings.length, 1);
    f.block.gate.release();
    await turn();
    assert.equal(read.body, phase === "body");
    assert.equal(f.reads.length, 3);
    await refresh();
    assert.equal(f.reads.length, 4);
    assert.equal(f.reads.at(-1)?.timer.ms, 9234);
    assert.deepEqual([...f.active].sort(), ["mainb", "othera"]);
  });
}

for (const action of ["remove", "dispose", "replace"] as const) {
  test("a stale manifest is interrupted immediately on " + action + " and never activated", async t => {
    const f = fixture(t);
    f.block = { key: "maina", phase: action === "remove" ? "headers" : "body", gate: gate() };
    f.catalog = [descriptor("main", "a")];
    await background();
    await turn();
    const read = f.reads[0]!;
    f.catalog = action === "replace" ? [descriptor("main", "b")] : [];
    if (action === "dispose") await dispose(); else await background();
    assert.equal(read.init?.signal?.aborted, true);
    await turn();
    if (action === "replace") {
      assert.equal(f.reads[1]?.key, "mainb");
      await refresh();
    }
    assert.equal(pending(), false);
    f.block.gate.release();
    await turn();
    assert.deepEqual(f.starts, action === "replace" ? ["mainb"] : []);
    assert.equal(f.warnings.length, 0);
  });
}

test("repeated catalogs share one successful manifest read and retain its original budget", async t => {
  const f = fixture(t);
  configureTimeouts({ "plugin.packageLoad": 55555 });
  f.block = { key: "maina", phase: "body", gate: gate() };
  f.catalog = [descriptor("main", "a")];
  await background();
  await background();
  await background();
  f.block.gate.release();
  await refresh();
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0]?.timer.ms, 55555);
  assert.deepEqual(f.starts, ["maina"]);
});

test("a superseded rollback read cannot block the newer package", async t => {
  const f = fixture(t);
  f.catalog = [descriptor("main", "a")];
  await refresh();
  f.fail = "mainb";
  f.block = { key: "maina", phase: "body", gate: gate() };
  f.catalog = [descriptor("main", "b")];
  await background();
  const until = performance.now() + 3000;
  while (f.reads.length < 3 && performance.now() < until) await turn();
  const rollback = f.reads[2]!;
  assert.equal(rollback.key, "maina");
  f.catalog = [descriptor("main", "c")];
  await background();
  assert.equal(rollback.init?.signal?.aborted, true);
  await refresh();
  f.block.gate.release();
  await turn();
  assert.deepEqual(f.starts, ["maina", "mainb", "mainc"]);
  assert.deepEqual([...f.active], ["mainc"]);
});
