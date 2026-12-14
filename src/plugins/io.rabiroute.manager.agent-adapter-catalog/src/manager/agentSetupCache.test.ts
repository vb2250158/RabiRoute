import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentSetupCache } from "./agentSetupCache.js";

test("cold cache read is filtered, read-only and immune to late writes or file loss", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agent-display-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "data/cache/agent-end-setup.json");
  const cache = new AgentSetupCache(root);
  const active = new Set(["test"]);
  const item = { installed: true, hooks: { state: "ready" }, mcp: { state: "missing", canInstall: true }, quota: { state: "unsupported" } } as const;
  const stale = cache.begin();
  await cache.save({ presenceVersion: 1, agents: { test: item, other: item } }, cache.begin());
  await cache.save({ presenceVersion: 1, agents: { old: item } }, stale);
  assert.ok(!(await readFile(file, "utf8")).includes("canInstall"));
  const cold = new AgentSetupCache(root);
  const result = await cold.read(active);
  assert.deepEqual(Object.keys(result.agents), ["test"]);
  assert.equal(result.agents.test.hooks.state, "ready");
  await writeFile(file, "{");
  assert.deepEqual((await cold.read(active)).agents, {});
  await unlink(file);
  assert.deepEqual((await cold.read(active)).agents, {});
});
