import assert from "node:assert/strict";
import test from "node:test";
import { publishedDisplay } from "../../../../ribiwebgui/src/agentSessions/agentDisplay.js";

test("supplement only the matching legacy plugin and prefer live fields", () => {
  // Only the historical 0.1.2 declaration needs this display fallback.
  const id = "io.rabiroute.agent.gemini-cli", version = "0.1.2";
  const type = "geminiCli", capability = "agent.adapter.gemini-cli@1";
  const manifest = { type, capabilities: {} } as { type: string; capabilities: { rabiEnhancements?: unknown }; agentStateReporting?: boolean };
  const filled = publishedDisplay(manifest, id, version, capability);
  assert.equal(filled.agentStateReporting, true);
  assert.deepEqual(filled.capabilities.rabiEnhancements, [{ id: "skills", label: "Skills" }]);
  assert.equal(publishedDisplay(manifest, id, "0.1.4", capability), manifest);
  assert.equal(publishedDisplay(manifest, id, "foreign", capability), manifest);
  assert.equal(publishedDisplay(manifest, id, version, "other"), manifest);
  const live = { type, agentStateReporting: false, capabilities: { rabiEnhancements: [] } };
  const preferred = publishedDisplay(live, id, version, capability);
  assert.equal(preferred.agentStateReporting, false);
  assert.deepEqual(preferred.capabilities.rabiEnhancements, []);
});

test("the directory can check skills on published Copilot CLI and Roo Code builds", () => {
  for (const [name, type, version] of [
    ["copilot-cli", "copilotCli", "0.1.11"],
    ["roo-code", "rooCode", "0.1.3"]
  ] as const) {
    const id = "io.rabiroute.agent." + name;
    const capability = "agent.adapter." + name + "@1";
    const manifest = { type, capabilities: {} as { rabiEnhancements?: unknown } };
    assert.deepEqual(publishedDisplay(manifest, id, version, capability).capabilities.rabiEnhancements,
      [{ id: "skills", label: "Skills" }]);
    assert.equal(publishedDisplay(manifest, id, "unrecognized", capability), manifest);
    const disabled = { type, capabilities: { rabiEnhancements: [] } };
    assert.deepEqual(publishedDisplay(disabled, id, version, capability).capabilities.rabiEnhancements, []);
  }
});
