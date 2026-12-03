import assert from "node:assert/strict";
import test from "node:test";
import type { AndroidDisplayDirectoryEntry } from "../src/rabiLinkHomeClient";
import { groupPhoneAdbBridges } from "../../src/plugins/io.rabiroute.manager.core/web/computer/phoneDevice";

test("ADB follows the registered phone ID while unmatched bridges and independent displays remain accessible", () => {
  const bridge: AndroidDisplayDirectoryEntry = {
    target: { kind: "android-display", bridgeId: "usb" },
    name: "Android",
    online: true,
    capabilities: ["adb.status"],
    phoneDeviceId: "same-phone"
  };
  const different = { ...bridge, target: { ...bridge.target, bridgeId: "another-usb" }, phoneDeviceId: "absent-phone" };
  const surface = { ...bridge, target: { ...bridge.target, surfaceId: "surface" }, capabilities: ["screen.capture"] };
  const { byPhone, standalone } = groupPhoneAdbBridges([{ id: "same-phone" }, { id: "same-model" }], [bridge, different, surface]);
  assert.deepEqual(byPhone.get("same-phone"), [bridge]);
  assert.equal(byPhone.has("same-model"), false);
  assert.deepEqual(standalone, [different, surface]);
  assert.deepEqual(groupPhoneAdbBridges([], [bridge]).standalone, [bridge]);
});
