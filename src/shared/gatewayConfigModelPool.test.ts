import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeNapCatInstancesWithPool,
  normalizeNapCatInstances,
  type GatewayDefinition
} from "./gatewayConfigModel.js";

const localUrl = (port: number, pathname = "") => `http://127.0.0.1:${port}${pathname}`;

function route(overrides: Partial<GatewayDefinition> = {}): GatewayDefinition {
  return {
    id: "Rabi__pool",
    enabled: true,
    gatewayPort: 8790,
    messageAdapters: ["napcat"],
    messageAdapterType: "napcat",
    ...overrides
  } as GatewayDefinition;
}

test("a Route binding takes its connection facts from the pool", () => {
  const definition = route({
    napcatInstances: [{ id: "yeyu", enabled: true, autoLoginOnRabiStart: false, gatewayPort: 8789, httpUrl: "http://stale:3000" }]
  });
  const merged = mergeNapCatInstancesWithPool(definition, [{
    id: "yeyu",
    name: "夜雨",
    httpUrl: localUrl(13001),
    webuiUrl: localUrl(6099, "/webui"),
    workingDir: "C:/napcat/yeyu",
    botUserId: "188016425",
    accessToken: "token-a"
  }]);

  assert.equal(merged.length, 1);
  const instance = merged[0]!;
  assert.equal(instance.httpUrl, localUrl(13001), "pool origin wins over the stale Route mirror");
  assert.equal(instance.webuiUrl, localUrl(6099, "/webui"));
  assert.equal(instance.workingDir, "C:/napcat/yeyu");
  assert.equal(instance.botUserId, "188016425");
  assert.equal(instance.accessToken, "token-a");
  // Route-owned binding fields survive the merge.
  assert.equal(instance.gatewayPort, 8789);
  assert.equal(instance.autoLoginOnRabiStart, false);
  assert.equal(instance.enabled, true);
});

test("a Route with no pool entry keeps its inline facts unchanged", () => {
  const definition = route({
    napcatInstances: [{ id: "legacy", gatewayPort: 8791, httpUrl: localUrl(3001), workingDir: "C:/legacy" }]
  });
  const merged = mergeNapCatInstancesWithPool(definition, []);

  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.httpUrl, localUrl(3001));
  assert.equal(merged[0]?.workingDir, "C:/legacy");
});

test("an empty pool leaves the Route exactly as normalized", () => {
  const definition = route({
    napcatInstances: [{ id: "a", gatewayPort: 8791, httpUrl: localUrl(3001) }]
  });
  assert.deepEqual(mergeNapCatInstancesWithPool(definition, undefined), normalizeNapCatInstances(definition));
});

test("several bindings each resolve against their own pool entry", () => {
  const definition = route({
    napcatInstances: [
      { id: "a", gatewayPort: 8791, httpUrl: localUrl(3001) },
      { id: "b", gatewayPort: 8792, httpUrl: localUrl(3002) }
    ]
  });
  const merged = mergeNapCatInstancesWithPool(definition, [
    { id: "a", httpUrl: localUrl(9001) },
    { id: "b", httpUrl: localUrl(9002) }
  ]);

  assert.deepEqual(merged.map(item => item.httpUrl), [localUrl(9001), localUrl(9002)]);
  assert.deepEqual(merged.map(item => item.gatewayPort), [8791, 8792]);
});

