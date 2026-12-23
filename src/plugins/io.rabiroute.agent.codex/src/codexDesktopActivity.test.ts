import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { confirmedCodexEnds, type ObservedCodexTurn } from "./codexDesktopActivity.js";

const start = (turn_id: string) => ({ type: "turn_context", timestamp: 20, payload: { turn_id } });
const end = (turn_id: string, type = "task_complete", timestamp = 30) =>
  ({ type: "event_msg", timestamp, payload: { turn_id, type } });

test("only the recorded terminal event for the retained turn proves it ended", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "codex-retained-turn-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cases: [string, unknown[]][] = [
    ["completed", [start("A"), end("A")]],
    ["failed", [start("A"), end("A", "task_failed")]],
    ["aborted", [start("A"), end("A", "turn_aborted")]],
    ["still-working", [start("A")]],
    ["new-turn", [start("A"), end("A"), start("B")]],
    ["waiting", [start("A"), end("A", "request_user_input")]],
    ["other-turn", [start("B"), end("B")]],
    ["older-terminal", [start("A"), end("A", "task_complete", 10)]],
    ["ipc-advanced", [start("A"), end("A")]],
    ["identity-mismatch", [start("A"), end("A")]],
    ["unreadable", []]
  ];
  const pending = new Map<string, ObservedCodexTurn>();
  for (const [id, events] of cases) {
    pending.set(id, { turnId: "A", observedAtMs: 20 });
    const meta = { type: "session_meta", payload: { id: id === "identity-mismatch" ? "elsewhere" : id } };
    if (events.length) writeFileSync(path.join(root, id), [meta, ...events].map(x => JSON.stringify(x) + "\n").join(""));
  }
  const sizes: number[] = [];
  const matches = await confirmedCodexEnds(pending, ids => {
    sizes.push(ids.length);
    return ids.map(id => ({ id, rolloutPath: path.join(root, id) }));
  }, id => id === "ipc-advanced" ? 31 : null);
  assert.deepEqual(matches, ["completed", "failed", "aborted"]);
  assert.deepEqual(sizes, [8, 3]);
});

test("no retained ID skips IO and missing evidence never asserts idle", async () => {
  let reads = 0;
  const blocked = (): never => { reads++; throw new Error("busy index"); };
  const ids = new Map([["one", { turnId: "A", observedAtMs: 20 }]]);
  assert.deepEqual(await confirmedCodexEnds(new Map(), blocked, () => null), []);
  assert.equal(reads, 0);
  assert.deepEqual(await confirmedCodexEnds(ids, blocked, () => null), []);
  assert.equal(reads, 1);
  assert.deepEqual(await confirmedCodexEnds(ids, () => [], () => null), []);
  await assert.rejects(confirmedCodexEnds(ids, blocked, () => null, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(reads, 1);
});
