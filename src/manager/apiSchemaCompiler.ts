import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { FormatsPlugin } from "ajv-formats";

const load = createRequire(import.meta.url);
const addFormats = load("ajv-formats") as FormatsPlugin;

export function createApiSchemaCompiler(optimize: boolean, source = false): Ajv2020 {
  const compiler = new Ajv2020({ strict: true, allErrors: true, validateFormats: true, code: { optimize, source } });
  compiler.addKeyword({ keyword: "x-rabiroute-media", schemaType: "array", valid: true });
  addFormats(compiler);
  return compiler;
}

// Keep small contracts on the existing LRU. The build only emits large,
// self-contained schemas obtained from the public, built-in API definitions.
export const precompiledSchemaBytes = 8 * 1024;
const artifact = "./bundledApiValidators.cjs";
let validators: ReadonlyMap<string, ValidateFunction> | undefined;

export function findBundledApiValidator(key: string): ValidateFunction | undefined {
  if (!validators) {
    // Source-mode tests and standalone consumers may have no build artifact.
    // Only resolve this fixed, host-owned file next to the compiled module.
    validators = existsSync(new URL(artifact, import.meta.url))
      ? load(artifact) as ReadonlyMap<string, ValidateFunction> : new Map<string, ValidateFunction>();
  }
  // Use the complete canonical schema, including defaults and annotations.
  return validators.get(key);
}
