import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentWidgetPreferences } from "./agentWidgetPreferences.js";

test("overlapping widget requests observe ordered saves without applying cancelled changes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-widget-queue-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const run = agentWidgetPreferences(root, "agent-overlay");
  const first = { enabled: false, completedRetentionSeconds: 0, clickAction: "compose" as const };
  const second = { enabled: true, completedRetentionSeconds: 121, clickAction: "open" as const };
  const stop = new AbortController();
  const pending = Promise.all([run(first), run(), assert.rejects(run(second, stop.signal), /aborted/), run(), run(second)]);
  stop.abort();
  assert.deepEqual(await pending, [first, first, undefined, first, second]);
  assert.deepEqual(await agentWidgetPreferences(root, "agent-overlay")(), second);
  assert.deepEqual(await agentWidgetPreferences(root, "agent-questions")(), { enabled: true });
});

test("a corrupt retention value does not block the next valid widget update", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-widget-recovery-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const run = agentWidgetPreferences(root, "agent-overlay");
  assert.equal((await run()).completedRetentionSeconds, 180);
  await fs.mkdir(path.join(root, "data", "desktop"), { recursive: true });
  await fs.writeFile(path.join(root, "data", "desktop", "agent-overlay-retention-seconds"), "-1");
  await assert.rejects(run(), /Invalid overlay retention/);
  assert.equal((await run({ enabled: true, completedRetentionSeconds: 10 })).completedRetentionSeconds, 10);
});
