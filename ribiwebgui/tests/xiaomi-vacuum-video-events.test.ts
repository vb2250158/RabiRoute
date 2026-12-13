import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

test("vacuum video retains its camera preview and reads the session on owner events", async () => {
  const path = new URL("../../src/plugins/io.rabiroute.manager.xiaomi-home/web/components/renderers/VacuumVideoPreview.vue", import.meta.url);
  const require = createRequire(path);
  const vue = require("vue") as typeof import("vue");
  const sfc = compileScript(parse(readFileSync(path, "utf8")).descriptor, { id: "vacuum-preview-events" });
  const module = { exports: {} as { default?: { setup(...args: unknown[]): any } } };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const stream = Object.assign(new EventTarget(), { closed: false, close() { this.closed = true; } });
  const inspected = Promise.withResolvers<{ state: string }>();
  const sessions: string[] = [];
  const stopped: string[] = [];
  let current = "connecting";
  let mount = () => {};
  let unmount = () => {};
  let resourceReads = 0;
  vm.runInNewContext(transformSync(sfc.content, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, document, AbortController, AbortSignal, crypto,
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted: (hook: () => void) => { mount = hook; },
        onBeforeUnmount: (hook: () => void) => { unmount = hook; } };
      if (name.endsWith("/readPreviewCache")) return {
        readPersistentPreview: () => ({ state: "off", checkedAt: "17:30" }),
        writePersistentPreview() {}, previewAccessDenied: (status: number) => status === 403,
      };
      if (name.endsWith("/managerApi")) return { managerEventSource(path: string) {
        assert.equal(path, "/api/events");
        return stream;
      } };
      if (name.endsWith("/homeDeviceClient")) return {
        homeDeviceClient: { inspect() { resourceReads++; return inspected.promise; } },
        vacuumVideoClient: {
          passwordStatus: async () => ({ saved: true }),
          network: async () => ({}),
          current: async () => ({ sessionId: "original-session", state: "connecting" }),
          async status(id: string) { sessions.push(id); return { sessionId: id, state: current }; },
          async stop(id: string) { stopped.push(id); return { sessionId: id, state: "stopped" }; },
        },
      };
      return require(name);
    },
  });
  const scope = vue.effectScope();
  const panel = scope.run(() => module.exports.default!.setup({
    active: true, resourceId: "camera-resource", deviceId: "fixture-device",
  }, { expose() {} }));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const notify = (instanceId: string, name = "xiaomi.vacuum.video.changed") => stream.dispatchEvent(
    new MessageEvent("plugin_event", { data: JSON.stringify({ data: { instanceId, name, data: {} } }) }));
  try {
    mount();
    assert.equal(panel.resource.value.state, "off");
    assert.equal(resourceReads, 1);
    await settle();
    await panel.startVideo();
    await settle();
    assert.equal(panel.session.value.state, "connecting");
    assert.deepEqual(sessions, ["original-session"]);
    inspected.resolve({ state: "on" });
    await settle();
    assert.equal(panel.resource.value.state, "on");

    notify("another-plugin");
    notify("manager:xiaomi-home", "another-event");
    await settle();
    assert.equal(sessions.length, 1);
    current = "streaming";
    notify("manager:xiaomi-home");
    await settle();
    assert.equal(panel.session.value.state, "streaming");
    assert.deepEqual(sessions, ["original-session", "original-session"]);

    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    assert.equal(stream.closed, true);
    assert.deepEqual(stopped, ["original-session"]);
    notify("manager:xiaomi-home");
    await settle();
    assert.equal(sessions.length, 2);
  } finally {
    inspected.resolve({ state: "on" });
    unmount();
    scope.stop();
  }
});
