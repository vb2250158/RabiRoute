import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deviceViewKey, parseDeviceView, updateDevicePin, pinDevicesFirst, deviceMatches } from "../../src/plugins/io.rabiroute.manager.core/web/computer/deviceWorkspace";
import { withRegisteredComputerHosts, filterComputers, orderDeviceCards, type ComputerTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";

test("the desktop list stores only layout and pins under the current Manager and account", () => {
  assert.equal(deviceViewKey(undefined, "local"), undefined);
  assert.notEqual(deviceViewKey("a", "b"), deviceViewKey("b", "a"));
  assert.notEqual(deviceViewKey("a", "b"), deviceViewKey("a", "c"));
  assert.deepEqual(parseDeviceView(null), { list: false, pins: [] });
  assert.deepEqual(parseDeviceView("{"), { list: false, pins: [] });
  assert.deepEqual(parseDeviceView(JSON.stringify({
    list: "yes", pins: [null, 42, "computer:x", "phone:x", "computer:x", "junk", "glasses:h"], name: "ignored"
  })), { list: false, pins: ["computer:x", "phone:x", "glasses:h"] });
});

test("pins survive partial refreshes and do not mutate the Manager's default ordering", () => {
  const rows = orderDeviceCards([
    { status: "offline", key: "computer:x", name: "Alpha" },
    { status: "online", key: "computer:2", name: "Code 2" },
    { status: "online", key: "phone:x", name: "Phone" },
    { status: "online", key: "computer:1", name: "Code 1" }
  ]);
  const pins = updateDevicePin(updateDevicePin([], "computer:x"), "phone:x");
  const before = rows.map(row => row.key);
  const applied = parseDeviceView(JSON.stringify({ list: true, pins }));
  assert.equal(applied.list, true);
  assert.deepEqual(pinDevicesFirst(rows, applied.pins).map(r => r.key), ["phone:x", "computer:x", "computer:1", "computer:2"]);
  assert.deepEqual(pinDevicesFirst(rows.slice(0, 2), pins), rows.slice(0, 2));
  assert.deepEqual(pinDevicesFirst(rows, updateDevicePin(pins, "phone:x")).map(r => r.key), ["computer:x", "computer:1", "computer:2", "phone:x"]);
  assert.deepEqual(rows.map(row => row.key), before);
  assert.equal(pinDevicesFirst(rows, []), rows);
});

test("hardware name, alias, labels and readable OS work together with link status", () => {
  const host: ComputerTarget = { id: "h", instanceId: "pc", kind: "host", name: "Dev01", local: true, status: "online", platform: "win32-x64" };
  const hosts = withRegisteredComputerHosts([host], [
    { id: "here", isLocal: true, name: "Dev01", labels: { alias: "开发机", tags: ["编译"] } },
    { id: "peer", online: false, name: "Studio", platform: "darwin-arm64", labels: { alias: "设计本", tags: ["插画"] } }
  ]);
  const find = (q: string, status = "all") => filterComputers(hosts, q, "all", status).map(h => h.name);
  assert.deepEqual(find(" WINDOWS   编译"), ["开发机"]);
  assert.deepEqual(find("Dev01"), ["开发机"]);
  assert.deepEqual(find("macOS 插画", "offline"), ["设计本"]);
  assert.deepEqual(find("插画", "online"), []);
  assert.deepEqual(find("编译", "offline"), []);
  assert.equal(deviceMatches("随身 Android", ["随身手机", "android", undefined]), true);
  assert.equal(deviceMatches("随身 Android", ["随身手机", undefined]), false);
  assert.equal(host.name, "Dev01");
});

test("cards and list share the original actions and prioritize existing connections", () => {
  const source = (name: string) => readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/" + name, import.meta.url), "utf8");
  const page = source("computer/ComputerControlPage.vue");
  const parent = source("pages/RabiLinkPage.vue");
  const files = source("computer/DeviceComputerFiles.vue");
  assert.match(page, /#page-topbar-controls/);
  assert.match(page, /removeEventListener\(pageRefreshEvent, refreshDevices\)/);
  assert.match(page, /:aria-label="t\('设备列表'\)"/);
  assert.doesNotMatch(page, /<h2|setInterval|screen\.capture|control\.begin/);
  assert.match(parent, /@enroll="enroll"/);
  assert.match(parent, /nodes\.value\?\.openEnrollment\(\)/);
  assert.match(files, /client\.action\(target, body, signal\)/);
  assert.match(files, /watch\(identity/);
  assert.doesNotMatch(files, /fetch\(|localStorage|setInterval/);
});
