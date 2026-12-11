import assert from "node:assert/strict";
import { test } from "node:test";
import { marvisStartAppIds, scanMarvisAgentAdapter } from "./marvisManagerApi.js";

test("Marvis installation requires a real app entry in the system directory", async () => {
  assert.deepEqual(marvisStartAppIds(null), []);
  assert.deepEqual(marvisStartAppIds([{ Name: "Marvis setup program", AppID: "marvis-unrelated" }]), []);
  assert.deepEqual(marvisStartAppIds([{ Name: "马维斯", AppID: "Tencent.Marvis_123!App" },
    { Name: "Marvis", AppID: "Tencent.Marvis_123!App" }]), ["Tencent.Marvis_123!App"]);
  assert.deepEqual(marvisStartAppIds({ Name: "Workspace assistant", AppID: "custom.app" }, "custom.app"), ["custom.app"]);
  const scan = await scanMarvisAgentAdapter({ rootDir: "", marvisAppIds: [] });
  assert.equal(scan.agents.marvis.installed, false);
  assert.deepEqual(scan.marvisAppIds, []);
});
