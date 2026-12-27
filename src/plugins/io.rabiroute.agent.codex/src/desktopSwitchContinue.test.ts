import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import test from "node:test";
import { WebSocket } from "ws";
import { agentDeliveryMarkerForTest, CodexDesktopBridge, trackDesktopDelivery } from "./codexDesktopBridge.js";
import { createDesktopSwitchContinue } from "./desktopSwitchContinue.js";
import { createRepairedCodexDesktop } from "./windowsDesktopRepairedDelivery.js";

function frame(data: unknown) {
  const body = Buffer.from(JSON.stringify(data));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([size, body]);
}

// Both transports are in-memory fixtures. Neither can connect to a real Desktop.
function fixture(mode: "native" | "repaired" | "offline" = "native") {
  const abort = new AbortController();
  const methods: string[] = [];
  const starts: { threadId: string; input: { text: string }[] }[] = [];
  const state = {
    id: "thread", threadRuntimeStatus: { type: "idle" }, requests: [] as string[], queuedMessages: [] as string[],
    turnHistory: { history: {
      entitiesByKey: { first: { turnId: "older", status: "completed" }, last: { turnId: "old", status: "failed" } },
      islands: [{ entries: [{ value: "first" }, { value: "last" }] }]
    } }
  };
  const settings = {
    readOnly: false, receipt: false, confirmed: true, ownerChanged: false,
    archived: false, version: 13, invalidate: () => {}, current: true, afterLoad: "idle", wrongThread: false
  };
  const recovery = createDesktopSwitchContinue({
    readCodexThread: async () => ({ id: "thread", cwd: "sample", rolloutPath: "test.jsonl", archived: settings.archived }),
    ensureCodexDesktopDeliveryMarkerForTest(prompt, deliveryId = "") {
      return { prompt: prompt + "\n\n[投递编号]\ndeliveryId: " + deliveryId, deliveryId };
    }
  }, abort.signal, () => settings.readOnly, {
    receipt: async () => settings.receipt,
    bridge: options => new CodexDesktopBridge({
      ...options, platform: "win32", pipePaths: ["fixture"], deliveryReceiptGraceMs: 0,
      deliveryReceiptReader: async () => settings.confirmed,
      connectVerifiedWindowsPipe: async () => {
        if (mode !== "native") throw new Error("no native pipe");
        let discoveries = 0;
        const pipe = new Duplex({
          read() {},
          write(chunk, _encoding, done) {
            const { method, params, requestId, targetClientId } = JSON.parse(chunk.subarray(4).toString());
            methods.push(method);
            const broadcast = (name: string, args: object, sourceClientId = "owner") =>
              pipe.push(frame({ type: "broadcast", version: settings.version, method: name, params: args, sourceClientId }));
            if (method === "initialize") {
              for (const clientId of ["owner", "other"]) {
                broadcast("client-status-changed", { clientType: "desktop", clientId, status: "connected" }, clientId);
              }
            }
            if (method === "thread-owner-discovery") discoveries++;
            if (method === "thread-stream-following-changed") {
              const send = (change: unknown) => broadcast("thread-stream-state-changed",
                { hostId: "local", conversationId: "thread", change });
              settings.invalidate = () => send({ type: "patches", revision: 4, patches: [] });
              send({ type: "snapshot", revision: 3, conversationState: state });
              done();
              return;
            }
            if (method === "thread-follower-start-turn") {
              assert.equal(targetClientId, "owner");
              starts.push(params.turnStart.request);
            }
            pipe.push(frame({ type: "response", resultType: "success", requestId, result: { clientId: "observer" },
              handledByClientId: settings.ownerChanged && discoveries > 1 ? "other" : "owner" }));
            done();
          }
        });
        return pipe;
      }
    }),
    repaired: () => createRepairedCodexDesktop({
      readDirectory: async () => mode === "repaired" ? "repaired" : undefined,
      connect: async () => {
        const socket = Object.assign(new EventEmitter(), {
          readyState: WebSocket.OPEN,
          terminate() { socket.emit("close"); },
          send(bytes: string) {
            const { id, method, params } = JSON.parse(bytes);
            methods.push(method);
            if (method === "turn/start") starts.push(params);
            if (method === "thread/turns/list") {
              assert.deepEqual(params, { threadId: "thread", limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
            }
            if (method === "thread/resume") {
              assert.deepEqual(params, { threadId: "thread", excludeTurns: true });
              state.threadRuntimeStatus.type = settings.afterLoad;
            }
            const last = state.turnHistory.history.entitiesByKey.last;
            const result = method === "thread/read"
              ? { thread: { id: state.id, status: state.threadRuntimeStatus, requests: state.requests } }
              : method === "thread/resume" ? { thread: { id: settings.wrongThread ? "wrong" : "thread" } }
              : method === "thread/turns/list" ? { data: [{ id: last.turnId, status: last.status }] }
              : method === "turn/start" ? { turn: { id: settings.confirmed ? "new" : "" } } : {};
            if (id) socket.emit("message", Buffer.from(JSON.stringify({ id, result })));
          }
        });
        return {
          socket: socket as unknown as WebSocket, isCurrent: async () => settings.current,
          owner: { schemaVersion: 1, desktop: { pid: 1, started: "", package: "" }, launcherPid: 2, relayPid: 3, backendPid: 4, port: 1 }
        };
      }
    })
  });
  const send = (check: (options?: { loadedOriginal: true }) => Promise<boolean> = async () => true) =>
    recovery.continueOnce("thread", "old", check);
  return { abort, settings, methods, starts, state, send, idle: () => recovery.isIdle("thread", "old") };
}

for (const mode of ["native", "repaired"] as const) {
  test(mode + " starts only once with a stable marker and preserves the Desktop settings", async () => {
    const probe = fixture(mode);
    assert.equal(await probe.idle(), true);
    let authorized = 0;
    assert.deepEqual(await Promise.all([probe.send(async () => { authorized++; return probe.idle(); }), probe.send()]), [true, false]);
    assert.equal(authorized, 1);
    assert.equal(probe.starts.length, 1);
    const request = probe.starts[0];
    assert.equal(request.threadId, "thread");
    assert.deepEqual(Object.keys(request).sort(), mode === "native"
      ? ["clientUserMessageId", "cwd", "input", "threadId"] : ["clientUserMessageId", "input", "threadId"]);
    const prompt = request.input[0].text;
    assert.ok(agentDeliveryMarkerForTest(prompt));
    assert.match(prompt, /^继续刚才中断的任务。先核对已完成步骤和在途操作，避免重复执行，保留原有审批要求。\n\n\[投递编号\]\ndeliveryId: [a-f\d-]+$/);
    const other = fixture(mode);
    assert.equal(await other.send(), true);
    assert.equal(other.starts[0].input[0].text, prompt);
    assert.equal(probe.methods.some(method => /steer|resume/.test(method)), false);
  });

  test(mode + " refuses busy, unknown, archived, mismatched, approved-later or superseded tasks", async () => {
    const changes: Array<(probe: ReturnType<typeof fixture>) => void> = [
      p => { p.state.threadRuntimeStatus.type = "active"; },
      p => { p.state.threadRuntimeStatus.type = "notLoaded"; },
      p => { p.state.id = "another"; },
      p => { p.state.requests.push("approval"); },
      p => { p.state.turnHistory.history.entitiesByKey.last.turnId = "another"; },
      p => { p.state.turnHistory.history.entitiesByKey.last.status = "inProgress"; },
      p => { p.state.turnHistory.history.entitiesByKey.last.status = "completed"; },
      p => { p.settings.archived = true; },
      p => { p.settings.receipt = true; },
      p => { p.settings.readOnly = true; },
      p => { p.abort.abort(); }
    ];
    for (const change of changes) {
      const probe = fixture(mode);
      if (mode === "repaired") probe.settings.afterLoad = "notLoaded";
      change(probe);
      assert.equal(await probe.send(), false);
      assert.equal(probe.starts.length, 0);
    }
  });

  test(mode + " abort, read-only, veto and activity races stop the actual write", async () => {
    for (const race of ["abort", "readonly", "veto", "active"]) {
      const probe = fixture(mode);
      assert.equal(await probe.send(async () => {
        if (race === "abort") probe.abort.abort();
        if (race === "readonly") probe.settings.readOnly = true;
        if (race === "active") {
          probe.state.threadRuntimeStatus.type = "active";
          probe.settings.invalidate();
          await new Promise(resolve => setImmediate(resolve));
        }
        return race !== "veto";
      }), false);
      assert.equal(probe.starts.length, 0);
    }
  });

  test(mode + " an ambiguous receipt is not retried", async () => {
    const probe = fixture(mode);
    probe.settings.confirmed = false;
    assert.equal(await probe.send(), false);
    assert.equal(await probe.send(), false);
    assert.equal(probe.starts.length, 1);
  });

  test(mode + " user deliveries on independent connections take priority over recovery", async () => {
    const probe = fixture(mode);
    const release = trackDesktopDelivery("thread");
    try { assert.equal(await probe.idle(), false); }
    finally { release(); }
    assert.equal(await probe.idle(), true);
    let releaseSecond = () => {};
    try {
      assert.equal(await probe.send(async () => {
        releaseSecond = trackDesktopDelivery("thread");
        return true;
      }), false);
      assert.equal(probe.starts.length, 0);
    } finally { releaseSecond(); }
  });
}

test("the repaired owner only loads an authorized orphan by ID, then checks it again before starting", async () => {
  for (const result of ["idle", "active", "notLoaded", "wrong", "declined", "revoked"]) {
    const probe = fixture("repaired");
    probe.state.threadRuntimeStatus.type = "notLoaded";
    probe.state.turnHistory.history.entitiesByKey.last.status = "interrupted";
    probe.settings.wrongThread = result === "wrong";
    if (result === "active" || result === "notLoaded") probe.settings.afterLoad = result;
    assert.equal(await probe.idle(), true);
    assert.equal(probe.methods.includes("thread/resume"), false);
    let checks = 0;
    assert.equal(await probe.send(async options => {
      checks++;
      assert.deepEqual(options, checks === 1 ? undefined : { loadedOriginal: true });
      return result !== "declined" && !(result === "revoked" && checks > 1) && await probe.idle();
    }), result === "idle");
    assert.equal(probe.methods.filter(m => m === "thread/resume").length, result === "declined" ? 0 : 1);
    assert.equal(probe.starts.length, result === "idle" ? 1 : 0);
    if (result === "idle") assert.equal(checks, 2);
  }
});

test("a missing owner, a changed owner, pending input or an unknown snapshot protocol never starts", async () => {
  const offline = fixture("offline");
  assert.equal(await offline.idle(), false);
  assert.equal(await offline.send(), false);
  const changed = fixture();
  changed.settings.ownerChanged = true;
  const queued = fixture();
  queued.state.queuedMessages.push("queued");
  const version = fixture();
  version.settings.version++;
  const repaired = fixture("repaired");
  repaired.settings.current = false;
  for (const probe of [offline, changed, queued, version, repaired]) {
    assert.equal(await probe.send(), false);
    assert.equal(probe.starts.length, 0);
  }
});
