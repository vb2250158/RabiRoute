import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { endpointRouteProjection, readEndpointRouteDeclarations } from "../../../plugin-runtime-host/messageEndpointRouteConfig.js";

test("QQ Bot route registration preserves the channel management setting", async () => {
  const manifest = JSON.parse(await fs.readFile(new URL("../rabi.plugin.json", import.meta.url), "utf8"));
  const result = await readEndpointRouteDeclarations([{
    instance: { id: "endpoint:qqbot" },
    package: { runtimeRoot: fileURLToPath(new URL("../", import.meta.url)), manifest }
  }]);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.declarations.length, 1);
  for (const enabled of [undefined, true, false]) {
    const route = enabled === undefined ? {} : { qqbotManagementEnabled: enabled };
    assert.equal(endpointRouteProjection(route, result.declarations[0]!).qqbotManagementEnabled, enabled);
  }
});
