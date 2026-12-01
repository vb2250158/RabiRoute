import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions, marketRows, readMarketIndex } from "../src/pluginMarket";
import type { ManagedPlugin } from "../src/pluginManagementClient";

test("market collapses versions and offers only the applicable action across installed instances", () => {
  const pack = (version: string) => ({ pluginId: "echo", version, manifest: { hosts: [] }, source: "local", instanceIds: [] });
  const instance = (version: string) => ({ ...pack(version), installed: true, enabled: false, manifest: { version } }) as unknown as ManagedPlugin;
  const packages = ["1.2.0", "1.10.0-rc.9", "1.10.0-rc.11", "1.10.0"].map(pack);
  const [fresh] = marketRows(packages, []);
  assert.equal(fresh.pack.version, "1.10.0");
  assert.equal(fresh.action, "install");
  const old = instance("1.9.0");
  const [mixed] = marketRows(packages, [old, instance("1.10.0")]);
  assert.equal(mixed.action, "update");
  assert.deepEqual(mixed.outdated, [old]);
  assert.equal(marketRows(packages, [instance("2.0.0")])[0].action, null);
  assert.equal(marketRows(packages, [instance("1.10.0+local")])[0].action, null);
  assert.ok(compareVersions("1.10.0-rc.11", "1.10.0-rc.9") > 0);
});

test("public index exposes a real package with the published archive digest", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const body = await readFile(new URL("../../plugins/marketplace.json", import.meta.url), "utf8");
  t.mock.method(globalThis, "fetch", async () => Response.json(JSON.parse(body)));
  const entries = await readMarketIndex();
  const example = entries.find(entry => entry.pluginId === "example.manager.echo")!;
  const bytes = await readFile(new URL("../../examples/plugin-bundles/manager-echo-1.0.0.zip", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), example.release?.sha256);
});
