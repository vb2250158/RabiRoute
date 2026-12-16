import { strict as assert } from "node:assert";
import { test } from "node:test";
import { defaultSettings, launchRemote, probeViewer, readRemoteSettings, saveRemoteSettings, type DesktopRenderer }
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

test("a slow probe can recover without replaying the desktop launch", async t => {
  const actions: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    actions.push(action);
    if (actions.length === 1) throw new DOMException("slow", "TimeoutError");
    return Response.json({ data: { available: true, opened: action === "open" } });
  });
  assert.equal(await launchRemote(target, defaultSettings, 1280, ""), "desktop");
  assert.deepEqual(actions, ["probe", "probe", "open"]);
});

test("a probe distinguishes a missing renderer, access denial and an inconclusive response", async t => {
  let status = 200;
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).action, "probe");
    requests++;
    return Response.json({ data: { available: false, opened: false } }, { status });
  });
  assert.equal(await probeViewer(""), "unavailable");
  status = 403;
  assert.equal(await probeViewer(""), "denied");
  status = 401;
  assert.equal(await launchRemote(target, { ...defaultSettings, renderer: "desktop" }, 960, ""), "denied");
  status = 404;
  assert.equal(await probeViewer(""), "unconfirmed");
  assert.equal(requests, 4);
  status = 503;
  assert.equal(await probeViewer(""), "unconfirmed");
  assert.equal(requests, 6);
  assert.equal(await launchRemote(target, defaultSettings, 960, ""), "browser");
  assert.equal(await launchRemote(target, { ...defaultSettings, renderer: "desktop" }, 960, ""), "unconfirmed");
  assert.equal(requests, 10);
});

test("a damaged probe reply is not evidence of an uninstalled viewer", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ data: {} }));
  assert.equal(await probeViewer(""), "unconfirmed");
  assert.equal(request.mock.callCount(), 1);
});

test("transient probe failures may retry, but an uncertain open never retries or starts the browser", async t => {
  for (const lost of ["timeout", "busy", "malformed"]) {
    const actions: string[] = [];
    const request = t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      const action = JSON.parse(String(init.body)).action;
      actions.push(action);
      if (actions.length === 1) throw new TypeError("fetch failed");
      if (action === "probe") return Response.json({ data: { available: true } });
      if (lost === "timeout") throw new DOMException("slow", "TimeoutError");
      if (lost === "busy") return new Response(null, { status: 503 });
      return Response.json({ data: {} });
    });
    assert.equal(await launchRemote(target, defaultSettings, 960, ""), "uncertain");
    assert.deepEqual(actions, ["probe", "probe", "open"]);
    request.mock.restore();
  }
});

test("an obsolete card never opens a viewer or retries its probe for a replacement device", async t => {
  for (const status of [200, 503]) {
    let current = true;
    const device = { ...target };
    const request = t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      assert.equal(JSON.parse(String(init.body)).action, "probe");
      current = false;
      device.instanceId = "another-device";
      return Response.json({ data: { available: true } }, { status });
    });
    assert.equal(await launchRemote(device, defaultSettings, 960, "", () => current), "cancelled");
    assert.equal(request.mock.callCount(), 1);
    request.mock.restore();
  }
});
