import { strict as assert } from "node:assert";
import { test } from "node:test";
import { defaultSettings, launchRemote, readRemoteSettings, saveRemoteSettings, type DesktopRenderer }
  from "../../src/plugins/io.rabiroute.manager.core/web/computer/remoteDesktopSettings";
import type { ComputerTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";

const target = { instanceId: "node", ownerDeviceId: "host" } as ComputerTarget;

test("automatic rendering probes the local renderer at launch; explicit selections never switch silently", t => {
  const browser: { rabiRemoteDesktop?: DesktopRenderer } = {};
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const desktop = { ...defaultSettings, renderer: "desktop" as const };
  assert.equal(launchRemote(target, defaultSettings, 960), "browser");
  assert.equal(launchRemote(target, desktop, 960), "unavailable");
  const calls: unknown[] = [];
  let probes = 0;
  browser.rabiRemoteDesktop = {
    isAvailable() { probes++; return true; },
    open(request) { calls.push(request); return true; }
  };
  assert.equal(launchRemote(target, { ...defaultSettings, renderer: "browser" }, 960), "browser");
  assert.equal(probes, 0);
  assert.equal(launchRemote(target, { ...defaultSettings, fps: 30, maxWidth: 1920 }, 960), "desktop");
  assert.equal(launchRemote(target, desktop, 960), "desktop");
  assert.deepEqual(calls, [
    { ...target, fps: 30, maxWidth: 1920, exitShortcut: defaultSettings.exitShortcut },
    { ...target, fps: 60, maxWidth: 960, exitShortcut: defaultSettings.exitShortcut }
  ]);
  browser.rabiRemoteDesktop.open = () => false;
  assert.equal(launchRemote(target, defaultSettings, 960), "browser");
  browser.rabiRemoteDesktop.open = () => { throw Error("unknown launch state"); };
  assert.equal(launchRemote(target, defaultSettings, 960), "uncertain");
  browser.rabiRemoteDesktop.isAvailable = () => false;
  assert.equal(launchRemote(target, defaultSettings, 960), "browser");
});

test("all devices share saved remote defaults, preserving the exit shortcut and independent fields", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: data.get.bind(data), setItem: data.set.bind(data)
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  assert.deepEqual(readRemoteSettings(), defaultSettings);
  const exitShortcut = { ...defaultSettings.exitShortcut, code: "F9" };
  data.set("rabi.remoteDesktop.exitShortcut", JSON.stringify(exitShortcut));
  assert.ok(saveRemoteSettings({ renderer: "browser", fps: 24 }));
  assert.ok(saveRemoteSettings({ maxWidth: 1280 }));
  assert.deepEqual(readRemoteSettings(), { renderer: "browser", maxWidth: 1280, fps: 24, exitShortcut });
  data.set("rabi.remoteDesktop.settings", "bad data");
  assert.deepEqual(readRemoteSettings(), defaultSettings);
  Object.defineProperty(globalThis, "localStorage", { get() { throw Error("disabled"); } });
  assert.deepEqual(readRemoteSettings(), defaultSettings);
  assert.equal(saveRemoteSettings(defaultSettings), false);
});
