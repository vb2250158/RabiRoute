import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopAccountSwitch, type AccountSwitchCallbacks } from "./windowsDesktopAccountSwitch.js";
import type { WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

const target: WindowsCodexDesktopTarget = {
  packageId: "OpenAI.Codex_fixture", desktop: "ChatGPT.exe", processId: 10, started: "start",
  original: "codex.exe", backendPid: 11, backendStarted: "backend-start", backendDigest: "digest", needsRestart: true
};

function fixture(options: {
  unavailable?: boolean;
  readOnly?: boolean;
  closeError?: boolean;
  stopped?: (boolean | Error)[];
  failedStarts?: number;
  fail?: keyof AccountSwitchCallbacks;
} = {}, observer?: Parameters<typeof createDesktopAccountSwitch>[2]) {
  const calls: string[] = [];
  const failure = new Error("private callback failure");
  const step = async (name: keyof AccountSwitchCallbacks) => {
    calls.push(name);
    if (options.fail === name) throw failure;
  };
  const callbacks = {
    beforeExit: () => step("beforeExit"), whileStopped: () => step("whileStopped"), rollback: () => step("rollback")
  };
  let starts = 0;
  const service = createDesktopAccountSwitch(() => !options.readOnly, {
    async discover() {
      calls.push("discover");
      if (options.unavailable) throw new Error("unverified process");
      return target;
    },
    async close(value) {
      assert.equal(value, target);
      calls.push("close");
      if (options.closeError) throw new Error("exit receipt lost");
    },
    async stopped(value) {
      assert.equal(value, target);
      calls.push("stopped");
      const state = options.stopped?.shift();
      if (state instanceof Error) throw state;
      return state ?? true;
    },
    async start() {
      calls.push("start");
      if (++starts <= (options.failedStarts ?? 0)) throw new Error("missing startup receipt");
    }
  }, observer);
  return { calls, failure, service, run: () => service.restartForAccountSwitch(callbacks) };
}

const completed = ["discover", "beforeExit", "close", "stopped", "whileStopped", "start"];

test("a switch verifies the exact Windows owner and starts it only after the login callback", async () => {
  const { calls, run } = fixture();
  await run();
  assert.deepEqual(calls, completed);
});

test("a missing Desktop or read-only Manager rejects the request before any callback", async () => {
  for (const readOnly of [true, false]) {
    const { calls, run } = fixture({ readOnly, unavailable: true });
    await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE" });
    assert.deepEqual(calls, readOnly ? [] : ["discover"]);
  }
});

test("preflight and stopped-phase failures preserve the original error and restore a closed Desktop", async () => {
  for (const fail of ["beforeExit", "whileStopped"] as const) {
    const { calls, failure, run } = fixture({ fail });
    await assert.rejects(run(), error => error === failure);
    assert.deepEqual(calls, fail === "beforeExit" ? ["discover", "beforeExit"] : completed);
  }
});

test("an incomplete exit cannot switch login or restart over a concurrent Desktop", async () => {
  const { calls, run } = fixture({ stopped: [false, false] });
  await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED" });
  assert.deepEqual(calls, ["discover", "beforeExit", "close", "stopped", "stopped"]);
});

test("a lost close receipt only permits recovery of the original login", async () => {
  const { calls, run } = fixture({ closeError: true });
  await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED" });
  assert.deepEqual(calls, ["discover", "beforeExit", "close", "stopped", "start"]);
});

test("a lost close receipt with unknown process state does not attempt a second launch", async () => {
  const { calls, run } = fixture({ closeError: true, stopped: [new Error("inspection failed")] });
  await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED" });
  assert.deepEqual(calls, ["discover", "beforeExit", "close", "stopped"]);
});

test("failed recovery after a close or login write error reports an unconfirmed restart", async () => {
  for (const closeError of [true, false]) {
    const { calls, run, service } = fixture({ closeError, fail: "whileStopped", failedStarts: 1 });
    await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED" });
    assert.deepEqual(calls, closeError ? ["discover", "beforeExit", "close", "stopped", "start"] : completed);
    await service.withDesktopChange(async () => {});
  }
});

test("the observer sees the confirmed owner and the new launch without holding up the switch", async () => {
  let seen: WindowsCodexDesktopTarget | undefined;
  const { calls, run } = fixture({}, {
    beforeClose(value) {
      seen = value;
      calls.push("beforeClose");
      throw new Error("observer failed");
    },
    async afterStart() {
      calls.push("afterStart");
      throw new Error("observer rejected");
    }
  });
  await run();
  assert.equal(seen, target);
  assert.deepEqual(calls, ["discover", "beforeExit", "beforeClose", "close", "stopped", "whileStopped", "start", "afterStart"]);
});

test("a cancelled switch or recovery launch never confirms the new account to the observer", async () => {
  for (const options of [{ fail: "beforeExit" }, { closeError: true }, { fail: "whileStopped" }, { failedStarts: 1 }] as const) {
    const observed: string[] = [];
    const { run } = fixture(options, {
      beforeClose() { observed.push("closing"); },
      afterStart() { observed.push("started"); }
    });
    await assert.rejects(run());
    assert.deepEqual(observed, "fail" in options && options.fail === "beforeExit" ? [] : ["closing"]);
  }
});

test("a failed restart rolls the login back only after confirming shutdown a second time", async () => {
  const { calls, run } = fixture({ failedStarts: 1 });
  await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK" });
  assert.deepEqual(calls, [...completed, "stopped", "rollback", "start"]);
});

test("an unconfirmed or running owner blocks rollback without replaying the startup", async () => {
  for (const state of [false, new Error("cannot inspect process")]) {
    const { calls, run } = fixture({ failedStarts: 1, stopped: [true, state] });
    await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED" });
    assert.deepEqual(calls, [...completed, "stopped"]);
  }
});

test("a failed rollback or second startup never reports recovery", async () => {
  for (const fail of ["rollback", undefined] as const) {
    const { calls, run } = fixture({ failedStarts: 2, fail });
    await assert.rejects(run(), { message: "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED" });
    assert.deepEqual(calls, [...completed, "stopped", "rollback", ...(fail ? [] : ["start"])]);
  }
});

test("duplicate switches, repair activation and cold start share one exclusive Desktop lifecycle", async () => {
  const { calls, service, run } = fixture();
  const first = run();
  const duplicate = run();
  const coldStart = service.withDesktopChange(async () => { calls.push("unexpected"); });
  await Promise.all([first, ...[duplicate, coldStart].map(request =>
    assert.rejects(request, { message: "MODEL_SERVICE_CODEX_DESKTOP_BUSY" }))]);
  assert.deepEqual(calls, completed);
  await service.withDesktopChange(async () => { calls.push("new request"); });
  assert.equal(calls.at(-1), "new request");
});
