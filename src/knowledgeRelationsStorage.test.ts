import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPlan, createRecentMemory, updatePlan, updateRecentMemory, getPlan, getRecentMemory } from "./roleKnowledge.js";

test("plan and memory links survive ordinary writes and explicitly clear", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-links-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = { title: "Release scope", focus: "Reviewed scope", keywords: ["scope"] };
  const plan = createPlan(dir, { ...base, status: "分析中", currentStepId: "review",
    steps: [{ id: "review", title: "Review", status: "进行中" }] });
  const link = { source: "knowledge", origin: { agent: "Example", kind: "plan", recordId: plan.id },
    detailUrl: "/api/roles/Example/plans/" + plan.id, reason: "Original plan" };
  const memory = createRecentMemory(dir, { ...base, content: "Confirmed change", relatedItems: [link] });
  const evidence = { source: "sessions", origin: { owner: "example", sessionId: "session-1" },
    detailUrl: "/api/agent/providers/example/sessions/session-1" };
  updatePlan(dir, plan.id, { relatedItems: [evidence] });
  updatePlan(dir, plan.id, { nextAction: "Verify" });
  updateRecentMemory(dir, memory.id, { title: "Updated scope" });
  assert.deepEqual(getPlan(dir, plan.id)?.relatedItems, [evidence]);
  assert.deepEqual(getRecentMemory(dir, memory.id)?.relatedItems, [link]);
  assert.throws(() => updatePlan(dir, plan.id, { relatedItems: ["guess"] }), /origin/);
  assert.deepEqual(getPlan(dir, plan.id)?.relatedItems, [evidence]);
  updateRecentMemory(dir, memory.id, { relatedItems: [] });
  assert.deepEqual(getRecentMemory(dir, memory.id)?.relatedItems, []);
});
