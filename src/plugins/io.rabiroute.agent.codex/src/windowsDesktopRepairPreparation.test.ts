import assert from "node:assert/strict";
import test from "node:test";
import { createWindowsDesktopRepairPreparation } from "./windowsDesktopRepairPreparation.js";

const target = { backendPid: 13, backendStarted: "start", processId: 1, started: "start", packageId: "package", backendDigest: "hash", original: "original", desktop: "desktop", needsRestart: true };
const candidate = { directory: "candidate", launcher: "launcher", revision: "revision" };

function fixture() {
  const controller = new AbortController();
  const options = { enabled: () => true, readOnly: () => false, ready: async () => false, discover: async () => target,
    install: async (_target: typeof target, validate: () => Promise<void>) => { await validate(); return candidate; }, signal: controller.signal };
  return { controller, options };
}

test("disabled, read-only and ready owners never stage", async () => {
  for (const [override, reason] of [[{ enabled: () => false }, "disabled"], [{ readOnly: () => true }, "disabled"],
    [{ ready: async () => true }, "ready"]] as const) {
    const { options } = fixture();
    const owner = createWindowsDesktopRepairPreparation({ ...options, ...override,
      discover: async () => { throw new Error("must not discover"); } });
    assert.deepEqual(await owner.prepare(), { state: "skipped", reason });
  }
});

test("concurrent requests share one preparation and expose only its revision", async () => {
  const { options } = fixture();
  let installs = 0;
  const owner = createWindowsDesktopRepairPreparation({ ...options, async install(target, validate) {
    installs++;
    return options.install(target, validate);
  } });
  const first = owner.prepare();
  assert.equal(owner.prepare(), first);
  assert.deepEqual(await first, { state: "prepared", revision: "revision" });
  assert.equal(installs, 1);
});

test("a changed Desktop rejects candidate publication, even during installation", async () => {
  const { options } = fixture();
  let current = target;
  const owner = createWindowsDesktopRepairPreparation({ ...options, discover: async () => current,
    install: async (_target, validate) => {
      current = { ...target, backendDigest: "changed" };
      await validate();
      assert.fail("no candidate should be returned");
    } });
  await assert.rejects(owner.prepare(), /changed during preparation/);
});

test("disposal stops preparation before install", async () => {
  const { options, controller } = fixture();
  const owner = createWindowsDesktopRepairPreparation({ ...options, discover: async () => {
    controller.abort();
    return target;
  }, install: async () => assert.fail("must not install") });
  await assert.rejects(owner.prepare(), { name: "AbortError" });
});
