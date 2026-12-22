// Compile the large published schemas once. Only the build imports the owning
// operation factories. A different plugin contract still compiles at runtime.
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import standaloneCode from "ajv/dist/standalone/index.js";
import { canonicalApiJson, prepareApiOperation } from "../dist/manager/apiOperationContract.js";
import { createApiSchemaCompiler, precompiledSchemaBytes } from "../dist/manager/apiSchemaCompiler.js";
import { createLanAgentComputerContract } from "../dist/plugins/io.rabiroute.manager.core/src/manager/lanAgentComputerRoutes.js";
import { createRabiControlOperations } from "../dist/plugins/io.rabiroute.manager.route-control/src/manager/rabiApiOperations.js";

// Assemble the published desktop profile without starting a device or calling a handler.
const computer = createLanAgentComputerContract();
const controls = createRabiControlOperations({ rootDir: fileURLToPath(new URL("../dist/", import.meta.url)) },
  undefined, { operation: { contract: computer }, androidDisplays: {} });
const device = controls.find(item => item.contract.operationId === "manager.device-control.execute").contract;
const compiler = createApiSchemaCompiler(false, true);
const keys = new Set();
for (const contract of [computer, device]) {
  const operation = prepareApiOperation({ contract, handler() { throw new Error("Build-time validation only"); } });
  if (!operation.selfContained()) throw new Error("Bundled validators require self-contained operation schemas.");
  for (const schema of [contract.request.body.schema, contract.responses["200"].schema]) {
    const key = canonicalApiJson(schema);
    if (Buffer.byteLength(key, "utf8") >= precompiledSchemaBytes) keys.add(key);
  }
}

const exportsByName = {};
const entries = [];
for (const key of keys) {
  const name = "validator" + entries.length;
  compiler.addSchema(JSON.parse(key), name);
  exportsByName[name] = name;
  entries.push("[" + JSON.stringify(key) + ",exports." + name + "]");
}
const code = standaloneCode(compiler, exportsByName)
  + "\nmodule.exports = new Map([" + entries.join(",") + "]);\n";
await writeFile(new URL("../dist/manager/bundledApiValidators.cjs", import.meta.url), code);
console.log("Prepared", entries.length, "bundled API schema validators.");
