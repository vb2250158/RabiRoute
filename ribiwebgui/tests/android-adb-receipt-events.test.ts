import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

test("the APK panel restores its pending receipt and refreshes only for its owner events", async () => {
  const file = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/AndroidAdbPanel.vue", import.meta.url);
  const require = createRequire(file);
  const vue = require("vue") as typeof import("vue");
  const source = compileScript(parse(readFileSync(file, "utf8")).descriptor, { id: "android-adb-receipt" });
  const code = transformSync(source.content, { loader: "ts", format: "cjs" }).code;
  let mount = () => {};
  let unmount = () => {};
  const document = Object.assign(new EventTarget(), { hidden: false });
  const streams: Array<EventTarget & { closed: boolean; close(): void }> = [];
  const paths: string[] = [];
  const requests: string[] = [];
  const target = { kind: "android-display", ownerDeviceId: "peer-a", bridgeId: "bridge-a" };
  const storageKey = "rabi-adb-install:" + JSON.stringify([target.ownerDeviceId, target.bridgeId]);
  const entries = new Map([[storageKey, "original-install"]]);
  let current = { state: "installing" };
  const module = { exports: {} as { default?: { setup(...args: unknown[]): any } } };
  vm.runInNewContext(code, {
    module, exports: module.exports, AbortController, AbortSignal, document,
    window: { sessionStorage: {
      getItem: (key: string) => entries.get(key),
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    } },
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted: (hook: () => void) => { mount = hook; },
        onBeforeUnmount: (hook: () => void) => { unmount = hook; } };
      if (name.endsWith("/i18n/index")) return { useI18n: () => ({ t: (value: string) => value }) };
      if (name.endsWith("/readPreviewCache")) return {
        readPreview: () => ({ state: "installing", received: 8, size: 8 }), writePreview: () => {},
      };
      if (name.endsWith("/managerApi")) return {
        managerAccessToken: () => "",
        managerEventSource(path: string) {
          paths.push(path);
          const stream = Object.assign(new EventTarget(), { closed: false, close() { this.closed = true; } });
          streams.push(stream);
          return stream;
        },
      };
      if (name.endsWith("/rabiLinkHomeClient")) return {
        async requestDeviceScreenOperation(_target: unknown, input: { action: string; requestId?: string }) {
          if (input.action === "adb.install.status") {
            assert.equal(input.requestId, "original-install");
            requests.push(input.requestId);
            return current;
          }
          return { apps: [] };
        },
      };
      return require(name);
    },
  });
  const scope = vue.effectScope();
  const panel = scope.run(() => module.exports.default!.setup({ entry: { target, online: true, capabilities: [] } }, { expose() {} }));
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
  const notify = (stream: EventTarget, instanceId: string, bridgeId: string) => stream.dispatchEvent(
    new MessageEvent("plugin_event", { data: JSON.stringify({ data: {
      instanceId, name: "android.adb.install.changed", data: { bridgeId },
    } }) }));
  try {
    assert.equal(panel.receipt.value.state, "installing");
    assert.equal(requests.length, 0);
    mount();
    await settle();
    assert.equal(paths[0], "/api/rabilink/peer/http/peer-a/manager/api/events");
    assert.equal(requests.length, 1);
    notify(streams[0]!, "manager:route-control", "bridge-b");
    notify(streams[0]!, "unrelated", "bridge-a");
    await settle();
    assert.equal(requests.length, 1);

    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(streams[0]?.closed, true);
    notify(streams[0]!, "manager:route-control", "bridge-a");
    await settle();
    assert.equal(requests.length, 1);

    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    streams[1]!.dispatchEvent(new Event("open"));
    await settle();
    assert.equal(requests.length, 2);
    current = { state: "installed" };
    notify(streams[1]!, "manager:route-control", "bridge-a");
    await settle();
    assert.equal(requests.length, 3);
    assert.equal(panel.receipt.value.state, "installed");
    assert.equal(entries.has(storageKey), false);
    assert.equal(streams[1]?.closed, true);
  } finally {
    unmount();
    scope.stop();
  }
});
