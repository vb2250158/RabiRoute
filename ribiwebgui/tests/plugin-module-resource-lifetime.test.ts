import assert from "node:assert/strict";
import { register } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { installWebRuntime } from "../src/webRuntime";

register(new URL("./fixtures/web-module-resource-loader.mjs", import.meta.url));
const { refreshWebPluginModules: refresh, disposeWebPluginModules: dispose, webPluginModulesPending: pending } =
  await import("../src/pluginModules");
const background = () => refresh({ initialization: "background" });
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function moduleOf(key: string, rev = "a") {
  const id = "deferred-" + key;
  return { id, rev: rev.repeat(64), version: "1", pluginId: id, resourceMode: "package",
    entryPath: "web/client.mjs", instances: [{ instanceId: id }] };
}
type Link = { removed: number; onload?: (() => void) | null; onerror?: (() => void) | null; remove(): void };
function fixture(t: TestContext, id: string, styles: string[] = []) {
  installWebRuntime({});
  const script = gate(), entered = gate(), activating = gate(), activation = gate();
  const scope = globalThis as typeof globalThis & { __webResourceFixture?: unknown };
  const doc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const links: Link[] = [], starts: string[] = [], evaluations: string[] = [], stopped: string[] = [];
  const timers: AbortController[] = [];
  const state = {
    catalog: [moduleOf(id)], links, starts, evaluations, stopped, script, entered, activating, activation,
    hangScript: false, hangActivation: false, styles,
    expire() { for (const timer of timers) timer.abort(new DOMException("Controlled deadline", "TimeoutError")); }
  };
  scope.__webResourceFixture = {
    async evaluate(key: string) {
      evaluations.push(key);
      if (key === id + "a") { entered.release(); if (state.hangScript) await script.promise; }
    },
    async start(key: string) {
      starts.push(key);
      if (key === id + "a") { activating.release(); if (state.hangActivation) await activation.promise; }
      return () => { stopped.push(key); };
    }
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    createElement: () => ({ removed: 0, remove(this: Link) { this.removed++; } }),
    head: { appendChild(link: Link) { links.push(link); } }
  } });
  t.mock.method(console, "warn", () => {});
  t.mock.method(AbortSignal, "timeout", () => {
    const timer = new AbortController();
    timers.push(timer);
    return timer.signal;
  });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/plugins/modules") return Response.json({ code: 0, data: { modules: state.catalog } });
    assert.ok(url.endsWith("/web/module.json"));
    const pluginId = url.split("/")[4]!;
    return Response.json({ schemaVersion: 1, pluginId, version: "1", backend: { pluginId, version: "1" },
      entry: "client.mjs", styles: pluginId === "deferred-" + id ? state.styles : [],
      runtime: { abi: "rabi-web-runtime/1", imports: [] } });
  });
  t.after(async () => {
    script.release(); activation.release();
    await dispose();
    await turn();
    delete scope.__webResourceFixture;
    if (doc) Object.defineProperty(globalThis, "document", doc);
    else Reflect.deleteProperty(globalThis, "document");
  });
  return state;
}

test("a failed stylesheet detaches its siblings and never starts the package script", async t => {
  const f = fixture(t, "failed", ["one.css", "two.css"]);
  await background(); await turn();
  const late = f.links[1]!.onload!;
  f.links[0]!.onerror!();
  await turn(); late();
  assert.deepEqual(f.links.map(link => link.removed), [1, 1]);
  assert.ok(f.links.every(link => !link.onerror && !link.onload));
  assert.deepEqual(f.evaluations, []);
  assert.equal(pending(), false);
});

test("a missing stylesheet event has a deadline, releases loaded links and allows explicit retry", async t => {
  const f = fixture(t, "css", ["loaded.css", "stuck.css"]);
  await background(); await turn();
  f.links[0]!.onload!();
  const late = f.links[1]!.onload!;
  assert.equal(pending(), true);
  f.expire(); await turn();
  assert.equal(pending(), false);
  assert.deepEqual(f.links.map(link => link.removed), [1, 1]);
  late(); await turn();
  assert.deepEqual(f.starts, []);
  f.styles = [];
  await refresh();
  assert.deepEqual(f.starts, ["cssa"]);
});

test("a new package interrupts a stale stylesheet without waiting for the old load event", async t => {
  const f = fixture(t, "swap", ["pending.css"]);
  await background(); await turn();
  f.styles = [];
  f.catalog = [moduleOf("swap", "b")];
  await background(); await turn();
  assert.equal(f.links[0]?.removed, 1);
  await refresh();
  assert.deepEqual(f.starts, ["swapb"]);
});

test("a timed-out import unblocks recovery and drops CSS but retirement joins real evaluation", async t => {
  const f = fixture(t, "slow", ["first.css"]);
  f.hangScript = true;
  await background(); await turn(); f.links[0]!.onload!();
  await f.entered.promise;
  assert.equal(pending(), true);
  f.expire(); await turn();
  assert.equal(pending(), false);
  assert.equal(f.links[0]?.removed, 1);
  let closed = false;
  const closing = dispose().then(() => { closed = true; });
  await turn();
  assert.equal(closed, false);
  f.script.release(); await closing;
  assert.deepEqual(f.starts, []);
});

test("a superseded script never activates and its successor waits for actual evaluation", async t => {
  const f = fixture(t, "script");
  f.hangScript = true;
  await background(); await f.entered.promise;
  f.catalog = [moduleOf("script", "b")];
  await background(); await turn();
  assert.deepEqual(f.evaluations, ["scripta"]);
  f.script.release();
  await refresh();
  assert.deepEqual(f.starts, ["scriptb"]);
});

test("entry resource deadlines do not abandon an activation that already owns cleanup", async t => {
  const f = fixture(t, "activation");
  f.hangActivation = true;
  await background(); await f.activating.promise;
  f.expire(); await turn();
  let closed = false;
  const closing = dispose().then(() => { closed = true; });
  await turn();
  assert.equal(closed, false);
  f.activation.release(); await closing;
  assert.deepEqual(f.stopped, ["activationa"]);
});
