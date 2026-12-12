import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CodexThreadCreationBlockedError, createCodexThreadWithReservation } from "../../../../codexThreadCreationReservations.js";
import { createCodexConfiguredBindingOperations, createCodexConfiguredDesktopStartup } from "./codexConfiguredBinding.js";

const previous = "019f0000-0000-7000-8000-000000000011";
const next = "019f0000-0000-7000-8000-000000000012";
const title = "QA role";
const updatedAt = "2026-12-01T00:00:00.000Z";

test("configured Desktop startup joins concurrent requests and awaits the verified owner", async () => {
  let ready = false;
  let launches = 0;
  let release!: () => void;
  const activated = new Promise<void>(resolve => { release = resolve; });
  const startup = createCodexConfiguredDesktopStartup({
    ready: async () => ready,
    activate: async () => { launches++; await activated; ready = true; }
  });
  const first = startup();
  const second = startup();
  await Promise.resolve();
  assert.equal(launches, 1);
  release();
  await Promise.all([first, second, startup()]);
  assert.equal(launches, 1);
});

test("configured lookup keeps the opaque live task when its sidebar cwd changes", async () => {
  const workspace = path.join(os.tmpdir(), "configured-workspace");
  const actualWorkspace = path.join(os.tmpdir(), "another-sidebar-workspace");
  const binding = { sessionId: previous, title, workspace };
  const operations = createCodexConfiguredBindingOperations({
    readExact: () => ({ id: previous, cwd: actualWorkspace, updatedAt, archived: false }),
    ensureDesktop: async () => {},
    create: async () => assert.fail("must not create a new task"),
    rename: async () => assert.fail("must not rename the live task"),
    awaitCreated: async () => assert.fail("must not wait for a replacement")
  });
  const expected = { status: "ready", sessionId: previous, workspace };
  assert.deepEqual(await operations.lookup(binding), expected);
  assert.deepEqual(await operations.recover(binding, async () => assert.fail("must not reserve a new task")), expected);
});

for (const original of ["archived", "missing"] as const) {
  test(`configured recovery for ${original} task reuses an acknowledged native ID after rename fails`, async t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-codex-binding-"));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    let creates = 0, renames = 0;
    const binding = { sessionId: previous, title, workspace };
    const replacement = { id: next, cwd: workspace, updatedAt, archived: false };
    const handler = () => createCodexConfiguredBindingOperations({
      readExact: id => id === previous
        ? original === "archived" ? { id: previous, cwd: workspace, updatedAt, archived: true } : null
        : id === next && creates ? replacement : null,
      ensureDesktop: async () => {},
      create: async args => {
        assert.equal(++creates, 1);
        assert.equal(args.prompt, "");
        assert.equal(args.cwd, workspace);
        args.onCreationStage?.("thread_created", next);
        throw new Error("Native name update interrupted after creation");
      },
      rename: async ({ threadId }) => { assert.equal(threadId, next); renames++; return { title }; },
      awaitCreated: async id => { assert.equal(id, next); return replacement; }
    });
    const reserve: Parameters<ReturnType<typeof handler>["recover"]>[1] = callbacks => createCodexThreadWithReservation({
      ...callbacks, rootDir: workspace, title, workspace, replacementForThreadId: previous,
      callerIntent: { key: "fixture-caller", hash: "fixture-frozen-intent" }
    });
    assert.equal((await handler().lookup(binding)).status, original);
    await assert.rejects(handler().recover(binding, reserve), (error: unknown) =>
      error instanceof CodexThreadCreationBlockedError && error.reservation.threadId === next
      && error.reservation.state === "uncertain" && error.reservation.error === "Native name update interrupted after creation");
    const expected = { status: "ready", sessionId: next, workspace };
    assert.deepEqual(await handler().recover(binding, reserve), expected);
    assert.deepEqual(await handler().recover(binding, reserve), expected);
    assert.equal(creates, 1);
    assert.equal(renames, 1);
  });
}

test("startup or index errors never become a missing task and never create", async () => {
  const workspace = path.join(os.tmpdir(), "configured-workspace");
  let indexReads = 0;
  const operations = createCodexConfiguredBindingOperations({
    ensureDesktop: async () => { throw new Error("original Desktop unreachable"); },
    readExact: () => { indexReads++; throw new Error("index unreadable"); },
    create: async () => assert.fail("must not create"),
    rename: async () => assert.fail("must not rename"),
    awaitCreated: async () => assert.fail("must not wait for a replacement")
  });
  await assert.rejects(operations.recover({ sessionId: previous, workspace, title },
    async () => assert.fail("must not reserve")), /original Desktop unreachable/);
  assert.equal(indexReads, 0);
});
