// Compile expensive published schemas once. Only the build imports the owning
// operation factories. A different plugin contract still compiles at runtime.
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import standaloneCode from "ajv/dist/standalone/index.js";
import { canonicalApiJson, prepareApiOperation } from "../dist/manager/apiOperationContract.js";
import { createApiSchemaCompiler, precompiledSchemaBytes } from "../dist/manager/apiSchemaCompiler.js";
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

// Only materialize static contracts. Handlers never run in a build.
const persona = [...createPersonaIdentityOperations({}), ...createPersonaShortcutOperations({})];
const endpoints = [...iterateNapcatApiOperations({}, createNapcatApiDescriptors(readNapcatApiManifest())),
  ...iterateNapcatWebuiApiOperations({})];
const endpointContracts = new Set(endpoints.map(row => row.contract));
const compiler = createApiSchemaCompiler(false, true);
const keys = new Set();
// NapCat validates both direct calls and HTTP calls. Keeping the small static
// schemas too prevents the two passes from evicting one another from the LRU.
for (const contract of [computer, device, agentSendOperationContract, ...persona.map(row => row.contract), ...endpointContracts]) {
  const operation = prepareApiOperation({ contract, handler() { throw new Error("Build-time validation only"); } });
  if (!operation.selfContained()) throw new Error("Bundled validators require self-contained operation schemas.");
  for (const schema of [contract.request.body.schema, contract.responses["200"]?.schema]) {
    if (schema === undefined) continue;
    const key = canonicalApiJson(schema);
    if (Buffer.byteLength(key, "utf8") >= precompiledSchemaBytes || endpointContracts.has(contract)) keys.add(key);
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
