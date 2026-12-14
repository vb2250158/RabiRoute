import assert from "node:assert/strict";
import test from "node:test";
import { publishedDisplay } from "./agentDisplay.js";
import fs from "node:fs";

test("supplement only the matching legacy plugin and prefer live fields", () => {
  const source = new URL("../../io.rabiroute.agent.gemini-cli/", import.meta.url);
  const read = (file: string) => JSON.parse(fs.readFileSync(new URL(file, source), "utf8"));
  const { type, capability, rabiEnhancements, agentStateReporting } = read("agent-adapter.json");
  const { id, version } = read("rabi.plugin.json");
  const manifest = { type, capabilities: {} } as { type: string; capabilities: { rabiEnhancements?: unknown }; agentStateReporting?: boolean };
  const filled = publishedDisplay(manifest, id, version, capability);
  assert.equal(filled.agentStateReporting, agentStateReporting);
  assert.deepEqual(filled.capabilities.rabiEnhancements, rabiEnhancements);
  assert.equal(publishedDisplay(manifest, id, "foreign", capability), manifest);
  assert.equal(publishedDisplay(manifest, id, version, "other"), manifest);
  const live = { type, agentStateReporting: false, capabilities: { rabiEnhancements: [] } };
  const preferred = publishedDisplay(live, id, version, capability);
  assert.equal(preferred.agentStateReporting, false);
  assert.deepEqual(preferred.capabilities.rabiEnhancements, []);
});
