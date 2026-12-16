import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Read the same host service declarations that create the kernel. Compiled
// hot-patch modules may wrap the code in strings, so inspect the source AST.
export function declaredServices(text, patchService) {
  const tree = ts.createSourceFile("controlPlaneRoutes.ts", text, ts.ScriptTarget.Latest, true);
  const result = new Set();
  function service(node) {
    if (ts.isCallExpression(node) && node.expression.getText() === "Object.freeze") return service(node.arguments[0]);
    if (ts.isCallExpression(node) && node.expression.getText() === "createSourcePatchHostService") {
      const declarations = ts.createSourceFile("sourcePatchService.ts", patchService, ts.ScriptTarget.Latest, true);
      const factory = declarations.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "createSourcePatchHostService");
      const value = factory?.body?.statements.find(ts.isReturnStatement)?.expression;
      if (!value) throw new Error("Source patch service missing");
      return service(value);
    }
    if (ts.isSpreadElement(node) && node.expression.getText() === "managerPluginHostServices") return;
    if (ts.isArrayLiteralExpression(node)) return node.elements.forEach(service);
    if (!ts.isObjectLiteralExpression(node)) throw new Error("Unsupported Manager host service declaration");
    const field = node.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === "capability");
    if (!field || !ts.isStringLiteral(field.initializer) || result.has(field.initializer.text)) throw new Error("Missing or duplicate host service");
    result.add(field.initializer.text);
  }
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "managerPluginHostServices") service(node.initializer);
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === "hostServices" &&
        ts.isArrayLiteralExpression(node.initializer) && node.initializer.elements[0]?.getText(tree) === "...managerPluginHostServices") {
      service(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!result.has("host.manager.operations@1") || !result.has("host.message-endpoints@4")) throw new Error("Missing manager services");
  return [...result].sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [payload, nodeVersion] = process.argv.slice(2);
  if (!payload || !/^\d+\.\d+\.\d+$/.test(nodeVersion)) throw new Error("Expected release payload and Node.js version");
  const text = await readFile(new URL("../src/manager/controlPlaneRoutes.ts", import.meta.url), "utf8");
  const capabilities = declaredServices(text, await readFile(new URL("../src/manager/sourcePatchService.ts", import.meta.url), "utf8"));
  const metadata = { schemaVersion: 1, capabilities, nodeVersion };
  await writeFile(path.join(payload, "dist/plugins/update-runtime.json"), JSON.stringify(metadata) + "\n", { flag: "wx" });
  console.log("Prepared", capabilities.length, "Manager services for the update catalog");
}
