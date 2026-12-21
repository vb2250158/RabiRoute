import fs from "node:fs/promises";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { compileAutomaticCode } from "./lib/automatic-code-compiler.mjs";
import { captureAutomaticInputs } from "./lib/automatic-update-inputs.mjs";
import { automaticWebDigest, automaticWebInputs } from "./lib/automatic-web-build.mjs";

// Only the standalone build command owns an otherwise idle process. Imported
// callers keep asynchronous file access, including the update worker.
const standalone = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const io = standalone
  ? { lstat: lstatSync, readFile: readFileSync, readdir: readdirSync, writeFile: writeFileSync }
  : fs;

async function captureBuildInputs(root) {
  // Source hashes, module definitions and the Web digest must describe the same
  // bytes. The backend already includes all of src, including Web subtrees.
  const rootFiles = new Set(["package.json", "package-lock.json", "tsconfig.json"]);
  const roots = ["src", ...rootFiles, ...automaticWebInputs.filter(file => !file.startsWith("src/"))];
  const inputs = await captureAutomaticInputs(root, roots, { reader: io });
  const inputHashes = {};
  for (const [filename, bytes] of inputs.files) {
    if (filename.startsWith("src/") || rootFiles.has(filename)) {
      inputHashes[filename] = createHash("sha256").update(bytes).digest("hex");
    }
  }
  return { inputHashes, webInputDigest: automaticWebDigest(root, inputs) };
}

export async function instrumentAutomaticCode(root) {
  const output = path.join(root, "dist");
  const configuration = JSON.parse(await fs.readFile(path.join(root, "source-patches/modules.json"), "utf8"));
  const managed = new Set(configuration.modules.map(entry => entry.source));
  const { inputHashes, webInputDigest } = await captureBuildInputs(root);
  const modules = [];
  async function visit(directory) {
    for (const entry of await io.readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) { await visit(filename); continue; }
      if (!entry.isFile() || !entry.name.endsWith(".js") || entry.name.endsWith(".test.js")) continue;
      const relative = path.relative(output, filename).replaceAll("\\", "/");
      const sourcePath = `src/${relative.replace(/\.js$/, ".ts")}`;
      const sourceHash = inputHashes[sourcePath];
      if (sourceHash === undefined) continue;
      const protectedReason = relative.startsWith("plugin-kernel/") || relative.startsWith("manager/automatic")
        || relative === "manager/planStorageStartupLifecycle.js"
        ? "The patch runtime, publication owner, and storage recovery lifecycle require a controlled switch."
        : managed.has(sourcePath) ? "This module belongs to the managed source-patch runtime." : undefined;
      const compiled = await io.readFile(filename, "utf8");
      const runtimeImport = path.relative(path.dirname(filename), path.join(output, "plugin-kernel/automaticCodeRuntime.js")).replaceAll("\\", "/");
      const candidate = protectedReason ? undefined : compileAutomaticCode(compiled, relative, runtimeImport.startsWith(".") ? runtimeImport : `./${runtimeImport}`);
      modules.push({ sourcePath, sourceHash, protectedReason,
        definition: candidate?.definition });
      if (candidate) await io.writeFile(filename, candidate.output);
    }
  }
  await visit(output);
  modules.sort((left, right) => left.sourcePath.localeCompare(right.sourcePath));
  const text = JSON.stringify({ schemaVersion: 1, modules, inputHashes, webInputDigest });
  await fs.mkdir(path.join(output, "automatic-code"), { recursive: true });
  await fs.writeFile(path.join(output, "automatic-code/catalog.json"), text);
  return { modules: modules.length, instrumented: modules.filter(entry => entry.definition && Object.keys(entry.definition.implementations).length).length };
}

if (standalone) {
  console.log(JSON.stringify(await instrumentAutomaticCode(process.cwd())));
}
