import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectAntigravityHooks } from "./antigravityHookInstallation.js";

test("Antigravity requires registration and a real Hook entry", async t => {
  const installRoot = await fs.mkdtemp(path.join(os.tmpdir(), "antigravity-setup-"));
  t.after(() => fs.rm(installRoot, { recursive: true, force: true }));
  const configPath = path.join(installRoot, "config.json");
  const state = () => inspectAntigravityHooks({ configPath, installRoot }).hooks.state;
  await fs.writeFile(configPath, JSON.stringify({ plugins: { "rabi-antigravity-context": { enabled: true } } }));
  assert.equal(state(), "missing");
  await fs.mkdir(path.join(installRoot, "scripts"));
  await fs.writeFile(path.join(installRoot, "scripts/rabi-antigravity-hook.mjs"), "throw Error()");
  await fs.copyFile(new URL("../../../rabi-antigravity-context/hooks.json", import.meta.url), path.join(installRoot, "hooks.json"));
  assert.equal(state(), "ready");
  await fs.writeFile(configPath, "{");
  assert.equal(state(), "failed");
});
