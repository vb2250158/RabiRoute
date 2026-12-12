import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { CodexDesktopPromptNotSentError } from "./codexDesktopBridge.js";
import { createOnRepairedAppServer, createRepairedCodexDesktop, deliverOnRepairedAppServer } from "./windowsDesktopRepairedDelivery.js";

const input = { threadId: "original-task", prompt: "fixture", cwd: "C:/Fixture", sandbox: "workspace-write", model: "fixture-model", reasoningEffort: "high" } as const;
const activeEvidence = (turnId: string) => ({
  readActivity: async () => ({ state: "active" as const, observedAtMs: 1, turnId })
});

test("a relaunched Desktop finds the newest live turn before rollout catches up", async () => {
  const calls: string[] = [];
  const reply = await deliverOnRepairedAppServer(async (method, params) => {
    calls.push(method);
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "active" } } };
    if (method === "thread/turns/list") {
      assert.deepEqual(params, { threadId: input.threadId, limit: 1, sortDirection: "desc" });
      return { data: [{ id: "live-turn", status: "inProgress" }] };
    }
    assert.equal(method, "turn/steer");
    assert.equal((params as { expectedTurnId: string }).expectedTurnId, "live-turn");
    return { turnId: "live-turn" };
  }, input, { readActivity: async () => ({ state: "inactive", observedAtMs: 1 }) });
  assert.equal(reply.action, "steered");
  assert.deepEqual(calls, ["thread/read", "thread/turns/list", "turn/steer"]);
});

test("the verified Desktop owner creates the task and sends the first screenshot to that exact ID", async () => {
  const commands: string[] = [];
  const stages: string[] = [];
  const result = await createOnRepairedAppServer(async (method, params) => {
    commands.push(method);
    if (method === "thread/start") return { thread: { id: "new-task" } };
    if (method === "thread/name/set") {
      assert.deepEqual(params, { threadId: "new-task", name: "Screenshot" });
      return {};
    }
    if (method === "thread/read") return { thread: { id: "new-task", status: { type: "idle" } } };
    assert.equal(method, "turn/start");
    assert.deepEqual(params, { threadId: "new-task", input: [
      { type: "text", text: "fixture", text_elements: [] },
      { type: "localImage", path: "C:/Fixture/test.png" }
    ], cwd: input.cwd, sandboxPolicy: { type: "workspaceWrite" } });
    return { turn: { id: "first-turn" } };
  }, { title: "Screenshot", prompt: input.prompt, cwd: input.cwd, sandbox: input.sandbox,
    developerInstructions: "", imagePaths: ["C:/Fixture/test.png"], onCreationStage: (stage, id) => {
      assert.equal(id, "new-task");
      stages.push(stage);
    } });
  assert.deepEqual(commands, ["thread/start", "thread/name/set", "thread/read", "turn/start"]);
  assert.deepEqual(stages, ["thread_created", "naming", "initial_turn"]);
  assert.equal(result.initialTurnStatus, "started");
});

test("the repaired Desktop inserts only into the exact active turn without changing its settings", async () => {
  const commands: { method: string; params: unknown }[] = [];
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    commands.push({ method, params });
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "active" }, turns: [{ id: "original-turn", status: "inProgress" }] } };
    return { turnId: "original-turn" };
  }, input, activeEvidence("original-turn"));
  assert.equal(result.action, "steered");
  assert.deepEqual(commands.map(command => command.method), ["thread/read", "turn/steer"]);
  assert.deepEqual(commands[1].params, { threadId: input.threadId, expectedTurnId: "original-turn", input: [{ type: "text", text: input.prompt, text_elements: [] }] });
});

test("the repaired Desktop starts the next turn in the original idle conversation with the requested model", async () => {
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "idle" }, turns: [] } };
    assert.equal(method, "turn/start");
    assert.deepEqual(params, { threadId: input.threadId, input: [{ type: "text", text: input.prompt, text_elements: [] },
      { type: "localImage", path: "C:/Fixture/test.png" }], cwd: input.cwd, sandboxPolicy: { type: "workspaceWrite" },
      model: input.model, effort: input.reasoningEffort });
    return { turn: { id: "next-turn" } };
  }, { ...input, imagePaths: ["C:/Fixture/test.png"] });
  assert.equal(result.action, "started");
});

test("the repaired connection queues behind the active turn and starts the original task once", async () => {
  const methods: string[] = [];
  let active = true;
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    methods.push(method);
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: active ? "active" : "idle" } } };
    assert.equal(method, "turn/start");
    assert.deepEqual(params, { threadId: input.threadId, input: [{ type: "text", text: input.prompt, text_elements: [] },
      { type: "localImage", path: "C:/Fixture/test.png" }], cwd: input.cwd, sandboxPolicy: { type: "workspaceWrite" },
      model: input.model, effort: input.reasoningEffort });
    return { turn: { id: "next-turn" } };
  }, { ...input, deliveryMode: "queue", imagePaths: ["C:/Fixture/test.png"] }, {
    ...activeEvidence("current-turn"),
    waitForTurnChange: async threadId => {
      assert.equal(threadId, input.threadId);
      assert.deepEqual(methods, ["thread/read"]);
      active = false;
    }
  });
  assert.equal(result.action, "started");
  assert.deepEqual(methods, ["thread/read", "thread/read", "turn/start"]);
});

test("the repaired owner resumes an unloaded conversation by ID without changing its settings", async () => {
  const methods: string[] = [];
  const result = await deliverOnRepairedAppServer(async (method, params) => {
    methods.push(method);
    if (method === "thread/loaded/list") throw new Error("Codex Desktop thread/loaded/list response timed out.");
    if (method === "thread/read" && methods.length === 1) return { thread: { id: input.threadId, status: { type: "notLoaded" } } };
    if (method === "thread/resume") {
      assert.deepEqual(params, { threadId: input.threadId, excludeTurns: true });
      return { thread: { id: input.threadId } };
    }
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "idle" } } };
    assert.equal(method, "turn/start");
    assert.equal((params as { threadId: string }).threadId, input.threadId);
    return { turn: { id: "verified-turn" } };
  }, input);
  assert.equal(result.action, "started");
  assert.deepEqual(methods, ["thread/read", "thread/resume", "thread/read", "turn/start"]);
});

test("the repaired owner does not send when resume fails or returns a different conversation", async () => {
  for (const rejectResume of [true, false]) {
    const methods: string[] = [];
    await assert.rejects(deliverOnRepairedAppServer(async method => {
      methods.push(method);
      if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "notLoaded" } } };
      if (rejectResume) throw new Error("resume rejected");
      return { thread: { id: "wrong-task" } };
    }, input), CodexDesktopPromptNotSentError);
    assert.deepEqual(methods, ["thread/read", "thread/resume"]);
  }
});

test("the repaired owner sends nothing when exact thread read times out", async () => {
  const methods: string[] = [];
  await assert.rejects(deliverOnRepairedAppServer(async method => {
    methods.push(method);
    throw new Error("Codex Desktop thread/read response timed out.");
  }, input), CodexDesktopPromptNotSentError);
  assert.deepEqual(methods, ["thread/read"]);
});

test("the accepted first turn can receive another attachment before its rollout is visible", async () => {
  const activeTurns = new Map<string, string>();
  let started = false;
  const rpc = async (method: string, params: unknown) => {
    if (method === "thread/start") return { thread: { id: input.threadId } };
    if (method === "thread/name/set") return {};
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: started ? "active" : "idle" } } };
    if (method === "turn/start") {
      started = true;
      return { turn: { id: "first-turn" } };
    }
    assert.equal(method, "turn/steer");
    assert.equal((params as { expectedTurnId: string }).expectedTurnId, "first-turn");
    return { turnId: "first-turn" };
  };
  const created = await createOnRepairedAppServer(rpc, {
    title: "Screenshot", prompt: input.prompt, cwd: input.cwd, sandbox: input.sandbox, developerInstructions: ""
  }, activeTurns);
  assert.equal(created.initialTurnStatus, "started");
  const result = await deliverOnRepairedAppServer(rpc, { ...input, imagePaths: ["C:/Fixture/next.png"] }, {
    ...activeEvidence("first-turn"),
    readActivity: async () => { throw new Error("The first turn has not been written to the rollout."); }
  }, activeTurns);
  assert.equal(result.action, "steered");
});

test("the repaired Desktop sends nothing when the conversation mismatches and never replays an uncertain write", async () => {
  const commands: string[] = [];
  await assert.rejects(deliverOnRepairedAppServer(async method => {
    commands.push(method);
    return { thread: { id: "wrong-object" } };
  }, input), CodexDesktopPromptNotSentError);
  assert.deepEqual(commands, ["thread/read"]);
  commands.length = 0;
  const uncertain = new Error("receipt timeout");
  await assert.rejects(deliverOnRepairedAppServer(async method => {
    commands.push(method);
    if (method === "thread/read") return { thread: { id: input.threadId, status: { type: "active" }, turns: [{ id: "current", status: "inProgress" }] } };
    throw uncertain;
  }, input, activeEvidence("current")), error => error === uncertain);
  assert.deepEqual(commands, ["thread/read", "turn/steer"]);
});

test("the verified socket survives readiness and delivery until the repair owner changes or is disposed", async t => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  let directory = "repair-1";
  let generation = 0;
  let connects = 0;
  const methods: string[] = [];
  server.on("connection", socket => socket.on("message", bytes => {
    const { id, method } = JSON.parse(bytes.toString());
    methods.push(method);
    const result = method === "thread/read" ? { thread: { id: input.threadId, status: { type: "idle" } } }
      : method === "turn/start" ? { turn: { id: "verified-turn" } } : {};
    if (typeof id === "number") socket.send(JSON.stringify({ id, result }));
  }));
  const desktop = createRepairedCodexDesktop({
    readDirectory: async () => directory,
    connect: async () => {
      connects += 1;
      const validatedGeneration = generation;
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
      await once(socket, "open");
      return { socket, isCurrent: async () => generation === validatedGeneration,
        owner: { schemaVersion: 1, desktop: { pid: 1, started: "", package: "" }, launcherPid: 2, relayPid: 3, backendPid: 4, port: address.port } };
    }
  });
  t.after(() => desktop.dispose());
  assert.deepEqual(await Promise.all([desktop.ready(), desktop.ready()]), [true, true]);
  assert.equal(await desktop.readThreadActivity(input.threadId), "idle");
  assert.equal(await desktop.readThreadActivity("another-thread"), undefined);
  assert.equal((await desktop.deliver(input))?.action, "started");
  assert.equal(connects, 1);
  assert.deepEqual(methods, ["initialize", "initialized", "thread/read", "thread/read", "thread/read", "turn/start"]);
  generation += 1;
  assert.equal(await desktop.ready(), true);
  assert.equal(connects, 2);
  directory = "repair-2";
  assert.equal(await desktop.ready(), true);
  assert.equal(connects, 3);
  desktop.dispose();
  assert.equal(await desktop.deliver(input), undefined);
  assert.equal(connects, 3);
});

test("a disconnected repaired owner releases a queued delivery before any prompt is sent", { timeout: 5_000 }, async t => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const methods: string[] = [];
  server.on("connection", socket => socket.on("message", bytes => {
    const { id, method } = JSON.parse(bytes.toString());
    methods.push(method);
    if (method === "thread/read") {
      socket.send(JSON.stringify({ id, result: { thread: { id: input.threadId, status: { type: "active" } } } }), () => socket.close());
    } else if (typeof id === "number") socket.send(JSON.stringify({ id, result: {} }));
  }));
  const desktop = createRepairedCodexDesktop({
    readDirectory: async () => "repair-fixture",
    connect: async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
      await once(socket, "open");
      return { socket, isCurrent: async () => true,
        owner: { schemaVersion: 1, desktop: { pid: 1, started: "", package: "" }, launcherPid: 2, relayPid: 3, backendPid: 4, port: address.port } };
    }
  });
  t.after(() => desktop.dispose());
  await assert.rejects(desktop.deliver({ ...input, deliveryMode: "queue" }), CodexDesktopPromptNotSentError);
  assert.deepEqual(methods, ["initialize", "initialized", "thread/read"]);
});
