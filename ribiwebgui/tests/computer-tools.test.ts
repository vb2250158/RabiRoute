import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceInstructions, instructionAvailability, instructionSection, type InstructionTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/deviceInstructionCatalog";
import { computerRequestSchema, terminalRequestSchema } from "../../apps/rabi-agent/lib/interactive-protocol.mjs";

const computer: InstructionTarget = { key: "machine", name: "test", online: true, target: { kind: "computer", instanceId: "one" },
  capabilities: ["files", "input", "screenshots"], terminalShells: ["powershell"] };
const actions = [
  ...deviceInstructions({ id: "manager.lan-agent.computer.execute", contract: { pathTemplate: "/computer", request: { body: { schema: computerRequestSchema } } } }),
  ...deviceInstructions({ id: "manager.lan-agent.terminals.execute", contract: { pathTemplate: "/terminals", request: { body: { schema: terminalRequestSchema } } } }),
];
const find = (action: string) => actions.find(item => item.action === action)!;

test("computer instructions are partitioned by task, not by shared endpoint or input spelling", () => {
  assert.equal(instructionSection(find("input")), "terminal");
  assert.equal(instructionSection(find("input.perform")), "desktop");
  assert.equal(instructionSection(find("file.read")), "files");
  assert.equal(instructionSection(find("upload.abort")), "files");
  assert.equal(instructionSection(find("screen.capture")), "desktop");
  assert.equal(instructionSection({ ...find("input.perform"), kind: "phone" }), "mobile");
  assert.deepEqual(actions.filter(item => instructionSection(item) === "terminal").map(item => item.action).sort(), ["close","get","input","list","open","resize"]);
});

test("disabling an individual tool never enables another and leaves authorized recovery reachable", () => {
  const limited = { ...computer, disabledFeatures: ["terminal", "input"] };
  for (const key of ["open", "input", "input.perform"]) assert.ok(instructionAvailability(find(key), limited));
  for (const key of ["list", "get", "close", "input.status", "control.end", "file.read", "screen.capture"]) assert.equal(instructionAvailability(find(key), limited), "", key);
  assert.ok(instructionAvailability(find("open"), { ...computer, terminalShells: [] }));
  assert.ok(instructionAvailability(find("open"), { ...computer, terminalShells: undefined }));
  assert.ok(instructionAvailability(find("open"), { ...computer, enabled: false }));
  assert.ok(instructionAvailability(find("upload.write"), { ...computer, enabled: false }));
  assert.equal(instructionAvailability(find("upload.abort"), { ...computer, enabled: false }), "");
  assert.ok(instructionAvailability(find("get"), { ...computer, online: false }));
});
