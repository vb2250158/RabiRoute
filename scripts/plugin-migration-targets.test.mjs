import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

test("desktop plugin migrations target the version shipped by each source manifest", async () => {
  const root = new URL("../", import.meta.url);
  const read = async file => JSON.parse(await fs.readFile(new URL(file, root), "utf8"));
  const { packages } = await read("plugins/profiles/package-migrations.json");
  for (const { packageId, toVersion, fromVersions } of packages) {
    const manifest = await read("src/plugins/" + packageId + "/rabi.plugin.json");
    assert.equal(toVersion, manifest.version, packageId + " migration target differs from the shipped plugin");
    assert.ok(!fromVersions.includes(toVersion), packageId + " cannot migrate to itself");
  }
});
