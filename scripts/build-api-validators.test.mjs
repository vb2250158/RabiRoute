// Run against the real backend artifact, including the same Ajv runtime used by the Manager.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalApiJson, compileApiContract } from "../dist/manager/apiOperationContract.js";
import { createApiSchemaCompiler, findBundledApiValidator } from "../dist/manager/apiSchemaCompiler.js";
import { createLanAgentComputerContract } from "../dist/plugins/io.rabiroute.manager.core/src/manager/lanAgentComputerRoutes.js";
import { createRabiControlOperations } from "../dist/plugins/io.rabiroute.manager.route-control/src/manager/rabiApiOperations.js";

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
