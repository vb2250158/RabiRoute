import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GenerationRuntime } from "./generationRuntime.js";
import type { PluginCandidate, PluginManifest } from "./types.js";

function candidate(name: string, revision = "one"): PluginCandidate {
  const path = `src/plugins/io.rabiroute.manager.${name}`;
  const manifest: PluginManifest = JSON.parse(readFileSync(`${path}/rabi.plugin.json`, "utf8"));
  return { instanceId: `manager:${name}`, revision, manifest, config: {},
    entry: { execution: "in_process", path: `${path}/manager.mjs` } };
}

test("Persona replacement preserves active Relay and HTML shares, Relay replacement refreshes both", async t => {
  const runtime = new GenerationRuntime({
    host: "manager",
    hostServices: ["host.manager.persona@2", "manager.core@1", "host.manager.rabilink-relay@2",
      "host.manager.operations@1", "host.peer-transports@1"].map(capability => ({ capability, value: {} })),
    executor: { async prepare(item) {
      return { activate(context) {
        for (const capability of item.manifest.provides) context.services.provide(capability, {});
      } };
    } }
  });
  t.after(() => runtime.dispose());
  const publish = async (persona: string, relay: string) => {
    await runtime.switch([candidate("persona", persona), candidate("rabilink-relay", relay), candidate("html-shares")]);
    await runtime.settle();
    const records = runtime.current().records;
    assert.equal(records.length, 3);
    assert.ok(records.every(row => row.status === "active"));
    return Object.fromEntries(records.map(row => [row.identity.instanceId, row.identity.activationId]));
  };
  const initial = await publish("one", "one");
  const role = await publish("two", "one");
  assert.notEqual(role["manager:persona"], initial["manager:persona"]);
  const transport = await publish("two", "two");
  for (const id of ["manager:rabilink-relay", "manager:html-shares"]) {
    assert.equal(role[id], initial[id], id);
    assert.notEqual(transport[id], role[id], id);
  }
});
