import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkbenchAgentEntry } from "./workbenchAgentCatalog";
import { agentNodeConfig, openCodeTextDefault, requestedTextModelLabel } from "./workbenchNodeDefaults";

function model(id: string, group: string, label = requestedTextModelLabel): WorkbenchAgentEntry {
  return { key: `model-service:${id}`, kind: "model-service", group: "api", label, provider: id,
    modelProvider: { id: group, label: "Model connection" } };
}

test("the text default uses the registered OpenCode service ID, even with another provider's duplicate model name", () => {
  const selection = openCodeTextDefault([
    model("other-service", "other-connection"),
    model("opencode-service", "api-family:OpenCode:connection"),
    model("another-opencode-model", "api-family:OpenCode:connection", "Flash"),
  ]);
  const original = { textOutput: true, textPrompt: "", cli: { provider: "codex" } };
  assert.deepEqual(agentNodeConfig(original, selection), { textOutput: true, textPrompt: "", apiModelId: "opencode-service" });
  assert.deepEqual(original.cli, { provider: "codex" });
});

test("an unavailable or ambiguous model leaves the normal node configuration in place", () => {
  const original = { textOutput: true, textPrompt: "" };
  assert.equal(agentNodeConfig(original, openCodeTextDefault([model("other-service", "other-connection")])), original);
  assert.equal(openCodeTextDefault([
    model("first-service", "api-family:OpenCode:first"), model("second-service", "api-family:OpenCode:second"),
  ]), undefined);
});
