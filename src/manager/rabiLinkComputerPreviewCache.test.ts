import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createComputerPreviewCache } from "../plugins/io.rabiroute.manager.route-control/src/manager/rabiLinkComputerPreviewCache.js";

test("computer preview survives a new cache owner and does not publish stale execution data", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "rabi-computer-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const time = new Date().toISOString();
  const cache = createComputerPreviewCache(root);
  await cache.save("local", "current", time, [
    { id: "remote", name: "Desk", deviceKind: "pc", platform: "windows", lastSeenAt: time,
      labels: { alias: "Study", tags: ["personal"] }, online: true, capabilities: ["input"], instanceId: "executor",
      token: "opaque", peerUrls: ["private"] },
    { id: "local", deviceKind: "pc", name: "Local", isLocal: true },
    { id: "phone", deviceKind: "phone", name: "Phone" }
  ]);
  const restarted = createComputerPreviewCache(root);
  assert.deepEqual(await restarted.read("local", "current"), [
    { id: "remote", name: "Desk", platform: "windows", lastSeenAt: time, labels: { alias: "Study" } }
  ]);
  assert.deepEqual(await restarted.read("local", "new-account"), []);
  assert.deepEqual(await restarted.read("other-manager", "current"), []);
  const names = await readdir(root);
  assert.equal(names.length, 1);
  const file = path.join(root, names[0]!);
  assert.doesNotMatch(await readFile(file, "utf8"), /executor|opaque|peerUrls|online|personal/);
  await cache.save("local", "current", new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), [
    { id: "remote", deviceKind: "pc", name: "Desk" }
  ]);
  assert.deepEqual(await restarted.read("local", "current"), []);
  await writeFile(file, "{{", "utf8");
  assert.deepEqual(await restarted.read("local", "current"), []);
});
