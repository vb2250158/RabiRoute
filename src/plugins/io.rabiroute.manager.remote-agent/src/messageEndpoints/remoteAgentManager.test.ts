import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import {
  controlUrlFromObservedAddress,
  REMOTE_AGENT_FILE_SINGLE_LIMIT_BYTES,
  REMOTE_AGENT_FILE_TOTAL_LIMIT_BYTES,
  RemoteAgentHub,
  type RemoteAgentTask,
  remoteAgentTaskEventContextRecord,
  remoteAgentTaskRequestContextRecord
} from "./remoteAgentManager.js";

test("RemoteAgentHub shares the bridge's default file size limits", () => {
  assert.equal(REMOTE_AGENT_FILE_SINGLE_LIMIT_BYTES, 10 * 1024 * 1024);
  assert.equal(REMOTE_AGENT_FILE_TOTAL_LIMIT_BYTES, 25 * 1024 * 1024);
});

test("Remote Agent task records preserve one scoped bilateral conversation", () => {
  const task = {
    taskId: "task-1",
    deviceId: "builder-device",
    message: "Run the full remote build.",
    taskKind: "build",
    threadName: "release-thread",
    files: [{ name: "notes.txt", size: 12, sha256: "abc" }],
    originGatewayId: "Rabi__XinghaiBuilder",
    originReplyContext: { routeProfileId: "XinghaiBuilder" },
    status: "delivered" as const,
    createdAt: "2026-07-21T08:00:00.000Z",
    updatedAt: "2026-07-21T08:01:00.000Z",
    events: []
  };
  const request = remoteAgentTaskRequestContextRecord(task);
  assert.equal(request.direction, "outbound");
  assert.equal(request.adapter, "remoteAgent");
  assert.equal(request.transport, "remoteAgent");
  assert.equal(request.gatewayId, "Rabi__XinghaiBuilder");
  assert.equal(request.instanceId, "builder-device");
  assert.equal(request.sessionId, "task-1");
  assert.match(request.conversationKey || "", /release-thread$/);
  assert.equal(request.text, "Run the full remote build.");
  assert.deepEqual(request.attachments, [{ id: "abc", kind: "file", name: "notes.txt", mimeType: undefined, size: 12 }]);

  assert.equal(remoteAgentTaskEventContextRecord(task, { taskId: "task-1", status: "progress", message: "50%" }), undefined);
  const result = remoteAgentTaskEventContextRecord(
    { ...task, status: "completed", updatedAt: "2026-07-21T08:02:00.000Z" },
    {
      taskId: "task-1",
      status: "completed",
      summary: "Build passed.",
      message: "All targets completed.",
      savedFiles: [{ name: "artifact.zip", size: 42, sha256: "def" }],
      device: { deviceId: "builder-device", deviceName: "Builder" }
    }
  );
  assert.equal(result?.direction, "inbound");
  assert.equal(result?.conversationKey, request.conversationKey);
  assert.equal(result?.replyToMessageId, request.messageId);
  assert.match(result?.text || "", /Build passed/);
  assert.match(result?.text || "", /All targets completed/);
  assert.deepEqual(result?.attachments, [{ id: "def", kind: "file", name: "artifact.zip", mimeType: undefined, size: 42 }]);
});

test("RemoteAgentHub rejects task events from devices that do not own the task", async () => {
  const conversationRecords: Array<{ direction: string; text: string }> = [];
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main",
    onConversationRecord: (record) => {
      conversationRecords.push({ direction: record.direction, text: record.text });
    }
  });
  const sentPayloads: string[] = [];
  const deviceRecord = {
    info: { deviceId: "builder-device" },
    socket: {
      readyState: WebSocket.OPEN,
      send: (payload: string) => sentPayloads.push(payload)
    },
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString()
  };
  (hub as unknown as { devices: Map<string, unknown> }).devices.set("builder-device", deviceRecord);

  const task = await hub.createTask({
    deviceId: "builder-device",
    originGatewayId: "main",
    message: "Run the remote build."
  });

  assert.throws(
    () => hub.receiveTaskEvent({
      taskId: task.taskId,
      status: "completed",
      device: { deviceId: "other-device" }
    }),
    /does not own task/
  );

  const updated = hub.receiveTaskEvent({
    taskId: task.taskId,
    status: "completed",
    device: { deviceId: "builder-device" }
  });
  assert.equal(updated.status, "completed");
  const terminalEventCount = updated.events.length;
  const duplicate = hub.receiveTaskEvent({
    taskId: task.taskId,
    status: "progress",
    device: { deviceId: "builder-device" },
    summary: "late duplicate"
  });
  assert.equal(duplicate.status, "completed");
  assert.equal(duplicate.events.length, terminalEventCount);
  assert.equal(sentPayloads.length, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(conversationRecords.map((record) => record.direction), ["outbound", "inbound"]);
  assert.equal(conversationRecords[0].text, "Run the remote build.");
});

test("Remote Agent callbacks retain the original recipient and do not redirect an accepted task", async () => {
  for (const scenario of ["original", "revoked", "retargeted", "no-agent", "unproven", "retired"]) {
    let live = true;
    const callbacks: string[] = [];
    const wires: string[] = [];
    const hub = new RemoteAgentHub({
      managerPort: 0,
      getDefaultGatewayId: () => "account",
      captureOrigin: (gatewayId, profileId, roleId) => {
        assert.deepEqual([gatewayId, profileId, roleId], ["account", "source", undefined]);
        return kind => kind === "history" ? live || scenario === "retargeted" : live && scenario !== "no-agent";
      },
      onConversationRecord: record => { callbacks.push(record.direction); },
      onTaskEvent: () => { callbacks.push("result"); }
    });
    const fixture = hub as unknown as {
      devices: Map<string, unknown>;
      origins: WeakMap<RemoteAgentTask, unknown>;
      savedPassword(): undefined;
    };
    fixture.savedPassword = () => undefined;
    fixture.devices.set("peer", {
      info: { deviceId: "peer" },
      socket: { readyState: WebSocket.OPEN, send: (value: string) => wires.push(value) }
    });
    const task = await hub.createTask({ deviceId: "peer", message: "fixture", originReplyContext: { routeProfileId: "source" } });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(callbacks, ["outbound"]);
    if (scenario === "unproven") fixture.origins.delete(task);
    const event = { taskId: task.taskId, device: { deviceId: "peer" }, status: "completed" as const };
    hub.receiveTaskEvent(event);
    // Change ownership after admission but before either scheduled callback.
    if (scenario === "revoked" || scenario === "retargeted") live = false;
    if (scenario === "retired") hub.stopAccepting();
    else hub.receiveTaskEvent(event);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(wires.length, 1);
    assert.equal(task.status, "completed");
    assert.equal(task.events.filter(item => item.status === "completed").length, 1);
    assert.deepEqual(callbacks, scenario === "original" ? ["outbound", "inbound", "result"]
      : scenario === "no-agent" || scenario === "retargeted" ? ["outbound", "inbound"] : ["outbound"], scenario);
    assert.equal(task.callbackStatus, scenario === "no-agent" ? "not_configured"
      : scenario === "original" || scenario === "retired" ? undefined : "blocked", scenario);
    fixture.devices.clear();
    await hub.shutdown();
  }
});

test("RemoteAgentHub keeps shutdown interruption when a late task callback fails", async () => {
  let callbackStartedResolve!: () => void;
  let rejectCallback!: (reason?: unknown) => void;
  const callbackStarted = new Promise<void>((resolve) => {
    callbackStartedResolve = resolve;
  });
  const callbackFailure = new Promise<void>((_resolve, reject) => {
    rejectCallback = reject;
  });
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main",
    onTaskEvent: async () => {
      callbackStartedResolve();
      await callbackFailure;
    }
  });
  const now = new Date().toISOString();
  const task: RemoteAgentTask = {
    taskId: "task-late-callback",
    deviceId: "builder-device",
    message: "Run the remote build.",
    taskKind: "build",
    files: [],
    originGatewayId: "main",
    status: "started",
    createdAt: now,
    updatedAt: now,
    events: []
  };
  (hub as unknown as { tasks: Map<string, RemoteAgentTask> }).tasks.set(task.taskId, task);

  hub.receiveTaskEvent({
    taskId: task.taskId,
    status: "progress",
    device: { deviceId: task.deviceId },
    message: "Still running."
  });
  await callbackStarted;

  const shutdown = hub.shutdown("Remote Agent plugin stopped.");
  rejectCallback(new Error("late callback failure"));
  await shutdown;

  const stored = hub.listTasks().find((item) => item.taskId === task.taskId);
  assert.equal(stored?.status, "interrupted");
  assert.equal(stored?.events.at(-1)?.status, "interrupted");
  assert.equal(stored?.events.some((event) => event.status === "failed"), false);
});

test("RemoteAgentHub aborts active callbacks and waits for them to finish during shutdown", async () => {
  let taskCallbackStartedResolve!: () => void;
  let conversationCallbackStartedResolve!: () => void;
  let taskCallbackRelease!: () => void;
  let conversationCallbackRelease!: () => void;
  const taskCallbackStarted = new Promise<void>(resolve => { taskCallbackStartedResolve = resolve; });
  const conversationCallbackStarted = new Promise<void>(resolve => { conversationCallbackStartedResolve = resolve; });
  const taskCallbackGate = new Promise<void>(resolve => { taskCallbackRelease = resolve; });
  const conversationCallbackGate = new Promise<void>(resolve => { conversationCallbackRelease = resolve; });
  const taskSignals: AbortSignal[] = [];
  const conversationSignals: AbortSignal[] = [];
  const waitForAbort = (signal: AbortSignal): Promise<void> => new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main",
    onTaskEvent: async (_task, _event, signal) => {
      taskSignals.push(signal);
      taskCallbackStartedResolve();
      await waitForAbort(signal);
      await taskCallbackGate;
    },
    onConversationRecord: async (_record, signal) => {
      conversationSignals.push(signal);
      conversationCallbackStartedResolve();
      await waitForAbort(signal);
      await conversationCallbackGate;
    }
  });
  const now = new Date().toISOString();
  const completedTask: RemoteAgentTask = {
    taskId: "task-callback-shutdown",
    deviceId: "builder-device",
    message: "Run the remote build.",
    taskKind: "build",
    files: [],
    originGatewayId: "main",
    status: "started",
    createdAt: now,
    updatedAt: now,
    events: []
  };
  const interruptedTask: RemoteAgentTask = {
    ...completedTask,
    taskId: "task-interrupted-shutdown"
  };
  const tasks = (hub as unknown as { tasks: Map<string, RemoteAgentTask> }).tasks;
  tasks.set(completedTask.taskId, completedTask);
  tasks.set(interruptedTask.taskId, interruptedTask);

  hub.receiveTaskEvent({
    taskId: completedTask.taskId,
    status: "completed",
    device: { deviceId: completedTask.deviceId }
  });
  await Promise.all([taskCallbackStarted, conversationCallbackStarted]);

  hub.stopAccepting("plugin disabled");
  assert.equal(taskSignals[0]?.aborted, true);
  assert.equal(conversationSignals[0]?.aborted, true);
  assert.throws(() => hub.receiveTaskEvent({
    taskId: interruptedTask.taskId,
    status: "completed",
    device: { deviceId: interruptedTask.deviceId }
  }), /stopping or inactive/);

  let shutdownSettled = false;
  const shutdown = hub.shutdown("plugin disabled").then(() => { shutdownSettled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(shutdownSettled, false);
  taskCallbackRelease();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(shutdownSettled, false);
  conversationCallbackRelease();
  await shutdown;

  assert.equal(hub.listTasks().find(item => item.taskId === interruptedTask.taskId)?.status, "interrupted");
});

test("RemoteAgentHub sends local files with remote tasks", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-"));
  const inputPath = path.join(tempDir, "notes.txt");
  fs.writeFileSync(inputPath, "hello remote file", "utf8");
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(tempDir, "connections.json"),
    fileStoreDir: path.join(tempDir, "files"),
    getDefaultGatewayId: () => "main"
  });
  const sentPayloads: string[] = [];
  const deviceRecord = {
    info: { deviceId: "builder-device" },
    socket: {
      readyState: WebSocket.OPEN,
      send: (payload: string) => sentPayloads.push(payload)
    },
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString()
  };
  (hub as unknown as { devices: Map<string, unknown> }).devices.set("builder-device", deviceRecord);

  const task = await hub.createTask({
    deviceId: "builder-device",
    originGatewayId: "main",
    message: "Use the attached file.",
    filePaths: [inputPath]
  });

  assert.equal(task.files.length, 1);
  assert.equal(task.files[0].name, "notes.txt");
  assert.equal(task.files[0].contentBase64, undefined);
  const payload = JSON.parse(sentPayloads[0]) as { task: { files: Array<{ name: string; contentBase64: string }> } };
  assert.equal(payload.task.files[0].name, "notes.txt");
  assert.equal(Buffer.from(payload.task.files[0].contentBase64, "base64").toString("utf8"), "hello remote file");
});

test("RemoteAgentHub stores returned remote files under the task file store", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-"));
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(tempDir, "connections.json"),
    fileStoreDir: path.join(tempDir, "files"),
    getDefaultGatewayId: () => "main"
  });
  const deviceRecord = {
    info: { deviceId: "builder-device" },
    socket: {
      readyState: WebSocket.OPEN,
      send: () => undefined
    },
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString()
  };
  (hub as unknown as { devices: Map<string, unknown> }).devices.set("builder-device", deviceRecord);
  const task = await hub.createTask({
    deviceId: "builder-device",
    originGatewayId: "main",
    message: "Return an artifact."
  });

  const updated = hub.receiveTaskEvent({
    taskId: task.taskId,
    status: "completed",
    device: { deviceId: "builder-device" },
    files: [{
      name: "../artifact.txt",
      contentBase64: Buffer.from("remote artifact", "utf8").toString("base64")
    }]
  });

  const saved = updated.events.at(-1)?.savedFiles?.[0];
  assert.ok(saved?.path);
  assert.equal(saved.name, "artifact.txt");
  assert.equal(fs.readFileSync(saved.path, "utf8"), "remote artifact");
  assert.ok(saved.path.startsWith(path.join(tempDir, "files", task.taskId)));
  assert.equal(updated.events.at(-1)?.files?.[0].contentBase64, undefined);
});

test("RemoteAgentHub connects to scanned devices with password handshake", async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  const expectedPassword = "test-only-secret-abcdef";
  server.on("upgrade", (request, socket, head) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (requestUrl.pathname !== "/api/remote-agent/control") return;
    wss.handleUpgrade(request, socket, head, (ws) => {
      const nonce = randomBytes(32).toString("base64url");
      ws.send(JSON.stringify({ type: "challenge", protocolVersion: 3, algorithm: "hmac-sha256", nonce }));
      ws.once("message", (data) => {
        const msg = JSON.parse(data.toString()) as { type?: string; proof?: string; protocolVersion?: number };
        const expectedProof = createHmac("sha256", expectedPassword)
          .update(`rabiroute.remote-agent.v3:manager:${nonce}`)
          .digest("base64url");
        if (msg.type !== "hello" || msg.protocolVersion !== 3 || msg.proof !== expectedProof) {
          ws.send(JSON.stringify({ type: "error", error: "Invalid remote Agent password." }));
          ws.close();
          return;
        }
        const serverProof = createHmac("sha256", expectedPassword)
          .update(`rabiroute.remote-agent.v3:server:${nonce}`)
          .digest("base64url");
        ws.send(JSON.stringify({
          type: "registered",
          protocolVersion: 3,
          serverProof,
          device: {
            deviceId: "builder-device",
            deviceName: "Builder",
            agentType: "codex",
            defaultCwd: "C:/work"
          }
        }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    wss.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main"
  });
  t.after(() => {
    hub.disconnectDevice("builder-device");
  });
  (hub as unknown as { discovered: Map<string, unknown> }).discovered.set("builder-device", {
    deviceId: "builder-device",
    deviceName: "Builder",
    agentType: "codex",
    host: "127.0.0.1",
    port: address.port,
    controlUrl: `ws://127.0.0.1:${address.port}/api/remote-agent/control`,
    protocolVersion: 3,
    discoveredAt: new Date().toISOString()
  });

  await assert.rejects(
    () => hub.connectDevice({ deviceId: "builder-device", password: "wrong" }),
    /Invalid remote Agent password/
  );

  const connected = await hub.connectDevice({ deviceId: "builder-device", password: expectedPassword });
  assert.equal(connected.connected, true);
  assert.equal(connected.deviceId, "builder-device");
  assert.equal(connected.passwordSaved, true);
  assert.equal(connected.defaultCwd, "C:/work");
});

test("RemoteAgentHub uses the observed discovery address for control URLs", () => {
  assert.equal(
    controlUrlFromObservedAddress("ws://192.168.0.57:8797/api/remote-agent/control", "26.26.26.1", 8801),
    "ws://26.26.26.1:8801/api/remote-agent/control"
  );
  assert.equal(
    controlUrlFromObservedAddress("", "10.0.0.5", 8797),
    "ws://10.0.0.5:8797/api/remote-agent/control"
  );
  assert.equal(
    controlUrlFromObservedAddress("wss://agent.example.com/api/remote-agent/control", "10.0.0.5", 443, true),
    "wss://agent.example.com/api/remote-agent/control"
  );
  assert.throws(
    () => controlUrlFromObservedAddress("wss://user:secret@agent.example.com/api/remote-agent/control", "10.0.0.5", 443, true),
    /invalid public control URL/
  );
  assert.throws(
    () => controlUrlFromObservedAddress("wss://agent.example.com/api/remote-agent/control?token=secret", "10.0.0.5", 443, true),
    /invalid public control URL/
  );
});

test("RemoteAgentHub requires the exact remote Agent protocol version", async () => {
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main"
  });
  for (const [deviceId, protocolVersion] of [["missing-version", undefined], ["old-version", 2], ["future-version", 4]] as const) {
    (hub as unknown as { discovered: Map<string, unknown> }).discovered.set(deviceId, {
      deviceId,
      host: "127.0.0.1",
      port: 8797,
      controlUrl: "ws://127.0.0.1:8797/api/remote-agent/control",
      protocolVersion,
      discoveredAt: new Date().toISOString()
    });
    await assert.rejects(
      () => hub.connectDevice({ deviceId, password: "test-only-secret-abcdef" }),
      /is incompatible; protocol 3 is required/
    );
  }
});

test("RemoteAgentHub rejects registered before a mutually authenticated challenge", async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.send(JSON.stringify({
        type: "registered",
        protocolVersion: 3,
        serverProof: "not-a-valid-proof",
        device: { deviceId: "spoofed-device" }
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    wss.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main"
  });
  (hub as unknown as { discovered: Map<string, unknown> }).discovered.set("spoofed-device", {
    deviceId: "spoofed-device",
    host: "127.0.0.1",
    port: address.port,
    controlUrl: `ws://127.0.0.1:${address.port}/api/remote-agent/control`,
    protocolVersion: 3,
    discoveredAt: new Date().toISOString()
  });
  await assert.rejects(
    () => hub.connectDevice({ deviceId: "spoofed-device", password: "test-only-secret-abcdef" }),
    /server authentication failed/
  );
});

test("RemoteAgentHub rejects an invalid bridge server proof", async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      const nonce = randomBytes(32).toString("base64url");
      ws.send(JSON.stringify({ type: "challenge", protocolVersion: 3, algorithm: "hmac-sha256", nonce }));
      ws.once("message", () => {
        ws.send(JSON.stringify({
          type: "registered",
          protocolVersion: 3,
          serverProof: "invalid-server-proof",
          device: { deviceId: "invalid-proof-device" }
        }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    wss.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-")), "connections.json"),
    getDefaultGatewayId: () => "main"
  });
  (hub as unknown as { discovered: Map<string, unknown> }).discovered.set("invalid-proof-device", {
    deviceId: "invalid-proof-device",
    host: "127.0.0.1",
    port: address.port,
    controlUrl: `ws://127.0.0.1:${address.port}/api/remote-agent/control`,
    protocolVersion: 3,
    discoveredAt: new Date().toISOString()
  });
  await assert.rejects(
    () => hub.connectDevice({ deviceId: "invalid-proof-device", password: "test-only-secret-abcdef" }),
    /server authentication failed/
  );
});

test("RemoteAgentHub closes and permanently settles an authentication timeout", async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  const password = "test-only-secret-abcdef";
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      const nonce = randomBytes(32).toString("base64url");
      ws.send(JSON.stringify({ type: "challenge", protocolVersion: 3, algorithm: "hmac-sha256", nonce }));
      ws.once("message", () => {
        const serverProof = createHmac("sha256", password)
          .update(`rabiroute.remote-agent.v3:server:${nonce}`)
          .digest("base64url");
        setTimeout(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "registered",
              protocolVersion: 3,
              serverProof,
              device: { deviceId: "slow-device" }
            }));
          }
        }, 60);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    wss.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-agent-test-"));
  const passwordStorePath = path.join(tempDir, "connections.json");
  const hub = new RemoteAgentHub({
    managerPort: 8790,
    passwordStorePath,
    connectionTimeoutMs: 20,
    getDefaultGatewayId: () => "main"
  });
  (hub as unknown as { discovered: Map<string, unknown> }).discovered.set("slow-device", {
    deviceId: "slow-device",
    host: "127.0.0.1",
    port: address.port,
    controlUrl: `ws://127.0.0.1:${address.port}/api/remote-agent/control`,
    protocolVersion: 3,
    discoveredAt: new Date().toISOString()
  });
  await assert.rejects(
    () => hub.connectDevice({ deviceId: "slow-device", password }),
    /connection timed out/
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(fs.existsSync(passwordStorePath), false);
  const device = hub.listDevices().find((item) => item.deviceId === "slow-device");
  assert.equal(device?.connected, false);
  assert.equal(device?.passwordSaved, false);
  assert.match(device?.connectionError || "", /connection timed out/);
});
