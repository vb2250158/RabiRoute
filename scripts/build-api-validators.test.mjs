// Run against the real backend artifact, including the same Ajv runtime used by the Manager.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalApiJson, compileApiContract, compilePluginDataSchema } from "../dist/manager/apiOperationContract.js";
import { createApiSchemaCompiler, findBundledApiValidator, loadBundledApiValidators, precompiledSchemaBytes } from "../dist/manager/apiSchemaCompiler.js";
import { createLanAgentComputerContract } from "../dist/plugins/io.rabiroute.manager.core/src/manager/lanAgentComputerRoutes.js";
import { createRabiControlOperations } from "../dist/plugins/io.rabiroute.manager.route-control/src/manager/rabiApiOperations.js";

import { agentSendOperationContract } from "../dist/plugins/io.rabiroute.manager.agent-communication/src/manager/agentSendOperations.js";
import { createPersonaIdentityOperations } from "../dist/plugins/io.rabiroute.manager.persona/src/manager/personaIdentityOperations.js";
import { createPersonaShortcutOperations } from "../dist/plugins/io.rabiroute.manager.persona/src/manager/personaShortcutOperations.js";
import { readNapcatApiManifest } from "../dist/plugins/io.rabiroute.endpoint.napcat/src/manager/napcatApiManifest.js";
import { createNapcatApiDescriptors } from "../dist/plugins/io.rabiroute.endpoint.napcat/src/manager/napcatApiCatalog.js";
import { iterateNapcatApiOperations } from "../dist/plugins/io.rabiroute.endpoint.napcat/src/manager/napcatApiOperations.js";
import { iterateNapcatWebuiApiOperations } from "../dist/plugins/io.rabiroute.endpoint.napcat/src/manager/napcatWebuiApiOperations.js";

// Assemble the published desktop profile without starting a device or calling a handler.
const computer = createLanAgentComputerContract();
const controls = createRabiControlOperations({ rootDir: fileURLToPath(new URL("../dist/", import.meta.url)) },
  undefined, { operation: { contract: computer }, androidDisplays: {} });
const device = controls.find(item => item.contract.operationId === "manager.device-control.execute").contract;
const computerTarget = { kind: "computer", instanceId: "test-instance" };

for (const [contract, target] of [[computer, {}], [device, { target: computerTarget }]]) {
  const request = contract.request.body.schema;
  const response = contract.responses["200"].schema;
  const compiled = compileApiContract({ contract });
  const status = { action: "control.status", ...target };

  test(contract.operationId + " matches ordinary Ajv validation", () => {
    const calls = request.anyOf.map(branch => ({ action: branch.properties.action.const, ...target }));
    const responses = response.properties.data.anyOf.flatMap(item => item.anyOf ?? [item]).map(branch =>
      ({ code: 0, data: Object.fromEntries((branch.required ?? []).map(name => [name, null])) }));
    for (const [schema, validator, accepted, rejected, probes] of [
      [request, compiled.bodyValidator, status, { action: "unknown-action" }, calls],
      [response, compiled.responseValidators.get("200")[0].body,
        { code: 0, data: { windows: [], truncated: false } }, { code: 0, data: null }, responses]
    ]) {
      const key = canonicalApiJson(schema);
      assert.equal(validator, findBundledApiValidator(key));
      assert.equal(canonicalApiJson(validator.schema), key);
      assert(Object.isFrozen(validator.schema));
      const ordinary = createApiSchemaCompiler(Buffer.byteLength(key) < 64 * 1024).compile(JSON.parse(key));
      assert.equal(validator(accepted), true);
      assert.equal(validator(rejected), false);
      for (const value of [null, [], {}, accepted, rejected, ...probes, accepted]) {
        assert.equal(validator(value), ordinary(value));
        assert.deepEqual(validator.errors, ordinary.errors);
      }
    }
  });

  test(contract.operationId + " falls back after a contract change", () => {
    const changed = structuredClone(contract);
    const schema = changed.request.body.schema;
    schema.anyOf = schema.anyOf.filter(item => item.properties.action.const !== "control.status");
    assert.equal(findBundledApiValidator(canonicalApiJson(schema)), undefined);
    const candidate = compileApiContract({ contract: changed });
    assert.notEqual(candidate.bodyValidator, compiled.bodyValidator);
    assert.equal(candidate.bodyValidator(status), false);
    assert.equal(compiled.bodyValidator(status), true);
    schema.anyOf[0].type = "not-a-type";
    assert.throws(() => compileApiContract({ contract: changed }), /schema is invalid/);
    assert.equal(compiled.bodyValidator(status), true);
  });
}

test("agent.send uses the published request validator without running a delivery", () => {
  loadBundledApiValidators();
  const schema = agentSendOperationContract.request.body.schema;
  const key = canonicalApiJson(schema);
  const { bodyValidator } = compileApiContract({ contract: agentSendOperationContract });
  assert.equal(bodyValidator, findBundledApiValidator(key));
  assert.equal(canonicalApiJson(bodyValidator.schema), key);
  assert.ok(Object.isFrozen(bodyValidator.schema));
  const runtime = createApiSchemaCompiler(true).compile(JSON.parse(key));
  const message = { deliveryId: "example", sender: { agentType: "dsh", sessionId: "example-session" },
    routeId: "example-route", channel: "speech", params: {}, payload: { type: "text", text: "hello" } };
  const legacy = { ...message, channel: "fennenote", params: { sessionId: "example", mode: "message" } };
  for (const value of [message, legacy, { ...legacy, params: { mode: "unknown" } },
    { ...message, channel: [] }, { ...message, payload: null }, null, {}, message]) {
    const before = structuredClone(value);
    const valid = runtime(value);
    assert.equal(bodyValidator(value), valid);
    assert.deepEqual(bodyValidator.errors, runtime.errors);
    assert.deepEqual(value, before);
  }
  assert.equal(bodyValidator(message), true);
  assert.equal(bodyValidator(legacy), true);
  assert.equal(bodyValidator(null), false);
  const changed = structuredClone(agentSendOperationContract);
  changed.request.body.schema = { ...schema, not: {} };
  const candidate = compileApiContract({ contract: changed }).bodyValidator;
  assert.notEqual(candidate, bodyValidator);
  assert.equal(candidate(message), false);
  assert.equal(bodyValidator(message), true);
});

test("static plugin validators match fresh Ajv and preserve the original schema metadata", () => {
  loadBundledApiValidators();
  // Only materialize static contracts. Handlers never run in a build.
  const persona = [...createPersonaIdentityOperations({}), ...createPersonaShortcutOperations({})];
  const endpoints = [...iterateNapcatApiOperations({}, createNapcatApiDescriptors(readNapcatApiManifest())),
    ...iterateNapcatWebuiApiOperations({})];
  const keys = new Set();
  const compiler = createApiSchemaCompiler(true);
  for (const { contract } of [...endpoints, ...persona]) {
    for (const schema of [contract.request.body.schema, contract.responses["200"]?.schema]) {
      if (schema === undefined) continue;
      const key = canonicalApiJson(schema);
      if (keys.has(key) || (Buffer.byteLength(key) < precompiledSchemaBytes && persona.some(row => row.contract === contract))) continue;
      keys.add(key);
      const input = JSON.parse(key);
      const validator = compilePluginDataSchema(input);
      assert.equal(validator, findBundledApiValidator(key), contract.operationId);
      const direct = compiler.compile(JSON.parse(key));
      for (const value of [null, {}, [], false, { code: 0, data: null }, { routeId: "r", instanceId: "i", params: {} }]) {
        assert.equal(validator(value), direct(value), contract.operationId);
        assert.deepEqual(validator.errors, direct.errors, contract.operationId);
      }
      assert.ok(Object.isFrozen(validator.schema));
      if (input && typeof input === "object") input.description = "updated declaration";
      assert.equal(canonicalApiJson(validator.schema), key);
    }
  }
  assert.ok(keys.size > 100);
  const first = endpoints[0].contract.request.body.schema;
  const changed = { ...first, not: {} };
  assert.equal(findBundledApiValidator(canonicalApiJson(changed)), undefined);
  assert.notEqual(compilePluginDataSchema(changed), compilePluginDataSchema(first));
  assert.throws(() => compilePluginDataSchema({ ...first, $id: "test" }), /self-contained/);
});
