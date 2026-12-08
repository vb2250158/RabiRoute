import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDesktopPetBinding } from "../shared/desktopSettingsContract.js";
import { DesktopPetWorkRouting } from "./desktopPetWorkRouting.js";

const pet = (settings: Record<string, unknown> = {}) => normalizeDesktopPetBinding({ enabled: true, packId: "sample", ...settings });
const cue = { sessionKey: "s1", turnKey: "t1", phase: "thinking" };

test("legacy bound mode and all-session mode receive only their intended work cues", () => {
  const routing = new DesktopPetWorkRouting(() => ({ legacy: pet(), all: pet({ workScopeMode: "all" }),
    off: pet({ workScopeMode: "all", workAnimationsEnabled: false, workBubblesEnabled: false }) }));
  assert.deepEqual([...routing.recipients(cue, { agentType: "dsh" })], ["all"]);
  assert.deepEqual([...routing.recipients({ ...cue, roleId: "legacy" }, {})], ["legacy", "all"]);
  assert.deepEqual([...routing.recipients({ ...cue, roleId: "legacy", phase: "detached" }, {})], ["legacy"]);
});

test("custom conditions combine within groups and deduplicate multiple matches without sharing turn metadata", () => {
  const routing = new DesktopPetWorkRouting(() => ({ custom: pet({ workScopeMode: "custom", workScopes: [
    { cwd: "C:\\Game\\", agentType: "dsh" }, { model: "active-model" }, { agentType: "dsh", model: "active-model" },
  ] }), invalid: pet({ workScopeMode: "custom", workScopes: [{}, { cwd: "relative", agentType: "dsh" }, { model: 1, agentType: "dsh" }] }) }));
  assert.deepEqual([...routing.recipients(cue, { cwd: "c:/game", agentType: "DSH", model: "active-model" })], ["custom"]);
  assert.deepEqual([...routing.recipients({ ...cue, phase: "completed" }, {})], ["custom"]);
  assert.deepEqual([...routing.recipients({ ...cue, turnKey: "t2" }, { cwd: "c:/game", agentType: "codex" })], []);
  assert.deepEqual([...routing.recipients({ ...cue, turnKey: "t3" }, { cwd: "c:/gameplay", agentType: "dsh" })], []);
  assert.deepEqual([...routing.recipients({ ...cue, turnKey: "t4" }, { model: "active-model" })], ["custom"]);
});

test("concurrent events reuse the compiled settings and bound the metadata cache", t => {
  let reads = 0;
  let settings = { custom: pet({ workScopeMode: "custom", workScopes: [{ model: "active-model" }] }) };
  const routing = new DesktopPetWorkRouting(() => { reads++; return settings; });
  routing.recipients(cue, { model: "active-model" }, 0);
  const start = performance.now();
  for (let i = 0; i < 20_000; i++) {
    const sessionKey = String(i % 256);
    const event = { sessionKey, turnKey: `turn-${sessionKey}`, phase: "working" };
    assert.equal(routing.recipients(event, { agentType: "codex", cwd: "C:/Game", model: "active-model" }, i).size, 1);
  }
  t.diagnostic(`20,000 simulated events across 256 sessions in ${Math.round(performance.now() - start)} ms`);
  assert.equal(reads, 1);
  for (let i = 0; i < 512; i++) routing.recipients({ ...cue, turnKey: `different-${i}` }, {}, 20_001);
  assert.equal(routing.recipients(cue, {}, 20_002).size, 0);
  settings = { custom: pet({ workScopeMode: "all" }) };
  routing.invalidate();
  assert.deepEqual([...routing.recipients(cue, {}, 20_003)], ["custom"]);
  assert.equal(reads, 2);
});
