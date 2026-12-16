import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import yazl from "yazl";
import { readDistribution } from "./prepare-windows.mjs";

async function fixture(t, extra = []) {
  const dir = await mkdtemp(path.join(tmpdir(), "rabi-catalog-zip-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const zip = path.join(dir, "portable.zip");
  const output = path.join(dir, "selected");
  const version = "0.15.254";
  const payloadSha256 = "9".repeat(64);
  const releaseId = version + "-" + payloadSha256.slice(0, 12);
  const versionPath = "versions/" + releaseId;
  const archive = new yazl.ZipFile();
  const add = (file, value) => archive.addBuffer(Buffer.from(value), file);
  add("current.json", JSON.stringify({ appId: "io.rabiroute.windows", versionPath, payloadSha256, releaseId }));
  const files = [];
  for (const file of ["版本更新日志.md", "版本更新日志_en.md", "package.json", "node.exe",
    "scripts/windows-release-components.json", "dist/plugins/packages/example/1.0.0/web/界面.mjs"]) {
    const data = Buffer.from("verified " + file);
    files.push({ path: file, size: data.length, sha256: createHash("sha256").update(data).digest("hex") });
    add(versionPath + "/" + file, data);
  }
  for (const file of extra) add(versionPath + "/" + file, "unlisted");
  add(versionPath + "/release-manifest.json", JSON.stringify({ packageVersion: version, releaseId, payloadSha256, files }));
  const ready = pipeline(archive.outputStream, createWriteStream(zip));
  archive.end();
  await ready;
  return { zip, output, version };
}

test("Windows catalog reads UTF-8 ZIP entries and skips both release notes", async t => {
  const { zip, output, version } = await fixture(t);
  const dir = await readDistribution(zip, output, version);
  const entry = "dist/plugins/packages/example/1.0.0/web/界面.mjs";
  assert.equal(await readFile(path.join(dir, entry), "utf8"), "verified " + entry);
  assert.deepEqual((await readdir(dir)).sort(), ["dist", "node.exe", "package.json", "release-manifest.json", "scripts"]);
});

test("Windows catalog rejects case collisions, unsafe names and unlisted plugin files", async t => {
  for (const file of ["dist/plugins/packages/example/1.0.0/web/界面.MJS", "dist/plugins/con.txt", "dist/plugins/unlisted.js"]) {
    const { zip, output, version } = await fixture(t, [file]);
    await assert.rejects(readDistribution(zip, output, version), /duplicate|Unsafe|Unlisted/);
  }
});
