import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isWebPatchInput, webPatchInputHash } from "./lib/web-patch-inputs.mjs";
import { captureAutomaticInputs, automaticInputsUnchanged } from "./lib/automatic-update-inputs.mjs";

test("local reference caches do not trigger a Web rebuild or affect its source hash", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-cache-inputs-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = path.join(root, "assets", "Reference-Cache");
  await fs.mkdir(path.dirname(cache), { recursive: true });
  const clean = await webPatchInputHash(root);
  await fs.mkdir(cache);
  await fs.writeFile(path.join(cache, "fixture.txt"), "local only");
  assert.equal(await webPatchInputHash(root), clean);
  for (const name of ["assets/reference-cache", "assets\\Reference-Cache\\nested\\fixture.txt", "ribiwebgui/dist/assets/reference-cache/file"]) {
    assert.equal(isWebPatchInput(name), false, name);
  }
  await fs.writeFile(path.join(root, "assets", "reference-cache.css"), "public");
  assert.notEqual(await webPatchInputHash(root), clean);
});

test("local reference cache trees are absent from automatic update snapshots", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-cache-snapshot-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = path.join(root, "assets", "reference-cache");
  await fs.mkdir(path.dirname(cache), { recursive: true });
  const clean = await captureAutomaticInputs(root, ["assets"]);
  await fs.mkdir(cache);
  await fs.writeFile(path.join(cache, "fixture.txt"), "local only");
  assert.equal(await automaticInputsUnchanged(root, clean), true);
  const current = await captureAutomaticInputs(root, ["assets"]);
  assert.equal(current.totalBytes, 0);
  assert.deepEqual([...current.directories], ["assets"]);
});


test("Web build watch includes new source modules and resources but excludes output and its own lock", async context => {
  for (const name of ["ribiwebgui/src/new/module.ts", "docs/user-guide/page.md", "assets/image.svg", "src/shared/contract.ts"]) assert.equal(isWebPatchInput(name), true);
  for (const name of ["ribiwebgui/dist/index.html", "ribiwebgui/.web-patch-build.lock", "node_modules/file.js", "src/manager.ts"]) assert.equal(isWebPatchInput(name), false);
  for (const name of ["src/plugins/io.test.endpoint/web/entry.ts", "src/plugins/io.test.endpoint/web/components/Card.vue", "src/plugins/io.test.endpoint/package.json"]) assert.equal(isWebPatchInput(name), true);
  for (const name of ["src/plugins/io.test.endpoint/data/secret.json", "src/plugins/io.test.endpoint/src/backend.ts", "src/plugins/external/local/cache.sqlite"]) assert.equal(isWebPatchInput(name), false);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-inputs-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "ribiwebgui/src"), { recursive: true });
  const first = await webPatchInputHash(root);
  await fs.writeFile(path.join(root, "ribiwebgui/.web-patch-build.lock"), "locked");
  assert.equal(await webPatchInputHash(root), first);
  await fs.writeFile(path.join(root, "ribiwebgui/src/new.ts"), "export const value = 1;");
  assert.notEqual(await webPatchInputHash(root), first);
});
