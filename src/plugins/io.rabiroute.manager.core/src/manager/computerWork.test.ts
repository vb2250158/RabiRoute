import assert from "node:assert/strict";
import test from "node:test";
import { ComputerWork } from "./computerWork.js";

function fixture() {
  const abort = new AbortController();
  const changes: string[] = [];
  const streams = new Map<string, (event: { type: string }) => void>();
  const work = new ComputerWork({
    subscribe: (instance, id, _after, receive) => {
      const key = instance + "/" + id;
      streams.set(key, receive);
      if (id === "finished") receive({ type: "exit" });
      return () => { streams.delete(key); };
    }
  }, instance => changes.push(instance), abort.signal);
  return { work, streams, changes, abort };
}

test("work is isolated by executor and function, with no path, command, output or session identifiers in directory hints", () => {
  const { work, streams, abort } = fixture();
  const request = { action: "open", command: "private command", cwd: "private directory" };
  const result = { terminalId: "private terminal", state: "running", pid: 444 };
  work.terminal("a", request, result, "Role A");
  work.terminal("b", { action: "open" }, result, "Role B");
  const done = work.observe("a", "Role A");
  work.transfer("a", "upload.begin", { uploadId: "private upload", path: "private path", size: 20, offset: 10, state: "uploading" }, "Role A");
  assert.deepEqual(work.snapshot("a", false), [
    { kind: "command", label: "Role A" }, { kind: "observation", label: "Role A" },
    { kind: "upload", label: "Role A", percent: 50 }
  ]);
  assert.equal(work.snapshot("a", true)[2]?.uploadId, "private upload");
  done?.();
  streams.get("a/private terminal")!({ type: "output" });
  assert.equal(work.snapshot("a", true).length, 2);
  streams.get("a/private terminal")!({ type: "exit" });
  assert.equal(work.snapshot("a", true)[0]?.kind, "upload");
  assert.equal(streams.size, 1);
  work.transfer("a", "upload.abort", { uploadId: "private upload", state: "aborted" }, "operator");
  assert.deepEqual(work.snapshot("a", true), []);
  assert.deepEqual(work.snapshot("b", false), [{ kind: "terminal", label: "Role B" }]);
  abort.abort();
  assert.equal(streams.size, 0);
  assert.deepEqual(work.snapshot("b", true), []);
});

test("overlapping observations share one hint until the last distinct request ends", () => {
  const { work, abort } = fixture();
  const slow = work.observe("a", "A");
  const fast = work.observe("a", "A");
  assert.deepEqual(work.snapshot("a", false), [{ kind: "observation", label: "A" }]);
  fast?.();
  fast?.();
  assert.deepEqual(work.snapshot("a", false), [{ kind: "observation", label: "A" }]);
  slow?.();
  assert.deepEqual(work.snapshot("a", false), []);
  abort.abort();
});

test("observation timeout follows the latest start and late completion cannot remove a fresh hint", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { work, abort } = fixture();
  const first = work.observe("a", "A");
  t.mock.timers.tick(30_000);
  const second = work.observe("a", "A");
  first?.();
  t.mock.timers.tick(30_000);
  assert.equal(work.snapshot("a", false).length, 1);
  t.mock.timers.tick(30_000);
  assert.deepEqual(work.snapshot("a", false), []);
  const fresh = work.observe("a", "A");
  second?.();
  assert.equal(work.snapshot("a", false).length, 1);
  fresh?.();
  assert.deepEqual(work.snapshot("a", false), []);
  abort.abort();
});

test("replayed exits, detached launches, duplicate opens and lost streams cannot become phantom running tasks", () => {
  const { work, streams, abort } = fixture();
  work.terminal("a", { action: "open" }, { terminalId: "finished", state: "running" }, "A");
  work.terminal("a", { action: "open", mode: "detached" }, { terminalId: "launch", state: "running" }, "A");
  assert.deepEqual(work.snapshot("a", false), []);
  for (let count = 0; count < 2; count++) work.terminal("a", { action: "open" }, { terminalId: "session", state: "running" }, "A");
  assert.equal(streams.size, 1);
  streams.get("a/session")!({ type: "disconnected" });
  assert.deepEqual(work.snapshot("a", false), []);
  abort.abort();
});

test("chunk updates only invalidate the matching directory once per burst, and the final frame clears downloading", async () => {
  const { work, changes, abort } = fixture();
  const block = { version: "file-version", path: "private", data: "private", size: 10, eof: false };
  for (let nextOffset = 1; nextOffset < 10; nextOffset++) work.transfer("a", "file.read", { ...block, nextOffset }, "A");
  assert.deepEqual(work.snapshot("a", false), [{ kind: "download", label: "A", percent: 90 }]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(changes, ["a"]);
  work.transfer("a", "file.read", { ...block, nextOffset: 10, eof: true }, "A");
  assert.deepEqual(work.snapshot("a", false), []);
  abort.abort();
});
