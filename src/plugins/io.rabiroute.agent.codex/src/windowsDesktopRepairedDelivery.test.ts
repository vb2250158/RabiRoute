import assert from "node:assert/strict";
import test from "node:test";
import { CodexDesktopPromptNotSentError } from "./codexDesktopBridge.js";
import { deliverOnRepairedAppServer } from "./windowsDesktopRepairedDelivery.js";

const input = { threadId: "original-task", prompt: "fixture", cwd: "C:/Fixture", sandbox: "workspace-write", model: "fixture-model", reasoningEffort: "high" } as const;
const activeEvidence = (turnId: string) => ({
  openExactThread: async () => { throw new Error("The original task is already loaded."); },
  wait: async () => {},
  readActivity: async () => ({ state: "active" as const, observedAtMs: 1, turnId })
});

test("the repaired Desktop inserts only into the exact active turn without changing its settings", async () => {
  const commands: { method: string; params: unknown }[] = [];
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    commands.push({ method, params });
    if (method === "thread/loaded/list") return { data: [input.threadId] };
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "active" }, turns: [{ id: "original-turn", status: "inProgress" }] } };
    return { turnId: "original-turn" };
  }, input, activeEvidence("original-turn"));
  assert.equal(result.action, "steered");
  assert.deepEqual(commands.map(command => command.method), ["thread/loaded/list", "thread/read", "turn/steer"]);
  assert.deepEqual(commands[2].params, { threadId: input.threadId, expectedTurnId: "original-turn", input: [{ type: "text", text: input.prompt, text_elements: [] }] });
});

test("the repaired Desktop starts the next turn in the original idle conversation with the requested model", async () => {
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    if (method === "thread/loaded/list") return { data: [input.threadId] };
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "idle" }, turns: [] } };
    assert.equal(method, "turn/start");
    assert.deepEqual(params, { threadId: input.threadId, input: [{ type: "text", text: input.prompt, text_elements: [] },
      { type: "localImage", path: "C:/Fixture/test.png" }], cwd: input.cwd, sandboxPolicy: { type: "workspaceWrite" },
      model: input.model, effort: input.reasoningEffort });
    return { turn: { id: "next-turn" } };
  }, { ...input, imagePaths: ["C:/Fixture/test.png"] });
  assert.equal(result.action, "started");
});

test("the repaired Desktop sends nothing when the conversation mismatches and never replays an uncertain write", async () => {
  const commands: string[] = [];
  await assert.rejects(deliverOnRepairedAppServer(async method => {
    commands.push(method);
    if (method === "thread/loaded/list") return { data: [input.threadId] };
    return { thread: { id: "wrong-object" } };
  }, input), CodexDesktopPromptNotSentError);
  assert.deepEqual(commands, ["thread/loaded/list", "thread/read"]);
  commands.length = 0;
  const uncertain = new Error("receipt timeout");
  await assert.rejects(deliverOnRepairedAppServer(async method => {
    commands.push(method);
    if (method === "thread/loaded/list") return { data: [input.threadId] };
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "active" }, turns: [{ id: "current", status: "inProgress" }] } };
    throw uncertain;
  }, input, activeEvidence("current")), error => error === uncertain);
  assert.deepEqual(commands, ["thread/loaded/list", "thread/read", "turn/steer"]);
});
