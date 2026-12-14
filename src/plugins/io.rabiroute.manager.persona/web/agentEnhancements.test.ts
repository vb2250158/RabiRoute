import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { enhancementDetail } from "./agentEnhancements";

const json = (file: string) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));

test("the integration dialog lists only the lifecycle events registered by each command plugin", () => {
  for (const adapter of ["codex", "workbuddy", "antigravity"]) {
    const path = adapter === "antigravity" ? "hooks.json" : "hooks/hooks.json";
    assert.deepEqual(enhancementDetail(adapter, "hook").steps.map(item => item.event),
      Object.keys(json(`rabi-${adapter}-context/${path}`).hooks));
  }
  assert.deepEqual(enhancementDetail("dsh", "hook").steps.map(step => step.event),
    ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "AssistantProgress", "Stop"]);
  assert.deepEqual(enhancementDetail("unknown", "hook").steps, []);
});

test("every published enhancement has details and no other tag claims lifecycle events", () => {
  const fallback = enhancementDetail("unknown", "unknown");
  for (const adapter of ["codex", "workbuddy", "antigravity", "dsh", "claude-code", "minimax-code", "opencode"]) {
    const descriptor = json(`io.rabiroute.agent.${adapter}/agent-adapter.json`);
    for (const { id } of [...descriptor.rabiEnhancements ?? [], { id: "subagents" }]) {
      const data = enhancementDetail(descriptor.type, id);
      assert.notEqual(data.summary, fallback.summary, id);
      assert.equal(data.steps.length > 0, id === "hook");
    }
  }
});
