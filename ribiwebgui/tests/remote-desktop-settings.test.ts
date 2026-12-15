import { strict as assert } from "node:assert";
import { test } from "node:test";
import { defaultSettings, launchRemote, readRemoteSettings, saveRemoteSettings, type DesktopRenderer }
  from "../../src/plugins/io.rabiroute.manager.core/web/computer/remoteDesktopSettings";
import type { ComputerTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";

const target = { instanceId: "node", ownerDeviceId: "host" } as ComputerTarget;

test("automatic rendering probes the local renderer at launch; explicit selections never switch silently", async t => {
  const browser: { rabiRemoteDesktop?: DesktopRenderer } = {};
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const desktop = { ...defaultSettings, renderer: "desktop" as const };
  assert.equal(await launchRemote(target, defaultSettings, 960), "browser");
  assert.equal(await launchRemote(target, desktop, 960), "unavailable");
  const calls: unknown[] = [];
  let probes = 0;
  browser.rabiRemoteDesktop = {
    isAvailable() { probes++; return true; },
    open(request) { calls.push(request); return true; }
  };
  assert.equal(await launchRemote(target, { ...defaultSettings, renderer: "browser" }, 960), "browser");
  assert.equal(probes, 0);
  assert.equal(await launchRemote(target, { ...defaultSettings, fps: 30, maxWidth: 1920 }, 960), "desktop");
  assert.equal(await launchRemote(target, desktop, 960), "desktop");
  assert.deepEqual(calls, [
    { ...target, fps: 30, maxWidth: 1920, autoFps: false, autoWidth: false, exitShortcut: defaultSettings.exitShortcut },
    { ...target, fps: 60, maxWidth: 960, autoFps: true, autoWidth: true, exitShortcut: defaultSettings.exitShortcut }
  ]);
  browser.rabiRemoteDesktop.open = () => false;
  assert.equal(await launchRemote(target, defaultSettings, 960), "browser");
  browser.rabiRemoteDesktop.open = () => { throw Error("unknown launch state"); };
  assert.equal(await launchRemote(target, defaultSettings, 960), "uncertain");
  browser.rabiRemoteDesktop.isAvailable = () => false;
  assert.equal(await launchRemote(target, defaultSettings, 960), "browser");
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
  assert.ok(saveRemoteSettings({ fps: 0, maxWidth: 0, renderer: "auto" }));
  assert.deepEqual(readRemoteSettings(), { renderer: "auto", fps: 0, maxWidth: 0, exitShortcut });
  data.set("rabi.remoteDesktop.settings", "bad data");
  assert.deepEqual(readRemoteSettings(), defaultSettings);
  Object.defineProperty(globalThis, "localStorage", { get() { throw Error("disabled"); } });
  assert.deepEqual(readRemoteSettings(), defaultSettings);
  assert.equal(saveRemoteSettings(defaultSettings), false);
});

test("Manager launch passes the requested desktop rate and treats a lost receipt as uncertain", async t => {
  const actions: string[] = [];
  let available = true, receipt: boolean | null = true;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "/api/lan-agent/desktop-renderer");
    const body = JSON.parse(String(options.body));
    actions.push(body.action);
    if (body.action === "open") {
      assert.equal(body.fps, 240);
      assert.equal(body.autoFps, false);
      assert.equal(body.autoWidth, true);
      assert.equal(body.maxWidth, 1280);
      assert.equal(body.instanceId, target.instanceId);
    }
    return Response.json({ code: 0, data: { available, opened: body.action === "open" && receipt } });
  });
  const settings = { ...defaultSettings, fps: 240 };
  assert.equal(await launchRemote(target, settings, 1280, ""), "desktop");
  receipt = null;
  assert.equal(await launchRemote(target, settings, 1280, ""), "uncertain");
  available = false;
  assert.equal(await launchRemote(target, settings, 1280, ""), "browser");
  assert.equal(await launchRemote(target, { ...settings, renderer: "desktop" }, 1280, ""), "unavailable");
  assert.equal(await launchRemote(target, { ...settings, renderer: "browser" }, 1280, ""), "browser");
  assert.deepEqual(actions, ["probe", "open", "probe", "open", "probe", "probe"]);
});
