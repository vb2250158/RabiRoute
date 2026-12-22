import assert from "node:assert/strict";
import test from "node:test";
import { publishedDisplay } from "./agentDisplay.js";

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
