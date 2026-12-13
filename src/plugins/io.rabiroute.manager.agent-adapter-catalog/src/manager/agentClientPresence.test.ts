import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { clientPresenceReader } from "./agentClientPresence.js";

test("a published adapter, state folder and arbitrary names are not client installations", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rabi-agent-presence-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  const controller = new AbortController();
  const check = clientPresenceReader(controller.signal, { PATH: root }, root);
  const bin = (name: string) => path.join(root, process.platform === "win32" ? `${name}.exe` : name);
  await mkdir(path.join(root, ".amp"));
  await mkdir(bin("aider"));
  await writeFile(bin("unknown-provider"), "must never be run", { mode: 0o755 });
  assert.equal(await check("amp"), false);
  assert.equal(await check("aider"), false);
  assert.equal(await check("unknown-provider"), false);
  await writeFile(bin("amp"), "must never be run", { mode: 0o755 });
  assert.equal(await check("amp"), true);
  assert.equal(await clientPresenceReader(controller.signal, { PATH: path.join(root, "elsewhere") }, root)("amp"), false);
  controller.abort();
  await assert.rejects(check("amp"), { name: "AbortError" });
});
