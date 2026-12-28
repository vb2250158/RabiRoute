import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pluginSourceDirectory } from "./lib/plugin-source-layout.mjs";
import { readPluginSourceIdentity } from "./lib/plugin-source-identity.mjs";

async function readVersionInput(file) {
  try { return await fs.readFile(file, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function writeVersionFiles(files, originals, updates) {
  const verify = async i => {
    if (await readVersionInput(files[i]) !== originals[i]) throw new Error("Plugin release inputs changed; retry from their current versions.");
  };
  for (let i = 0; i < files.length; i++) await verify(i);
  let index = 0, writing = false;
  try {
    for (; index < files.length; index++) {
      // Recheck later inputs after each write, including a declaration that was absent.
      if (index > 0) await verify(index);
      if (updates[index] === undefined) continue;
      writing = true;
      await fs.writeFile(files[index], updates[index]);
      writing = false;
    }
  } catch (error) {
    // Preserve edits made after a successful write. A failed write may have truncated its file.
    for (let i = 0; i < index; i++) {
      if (await readVersionInput(files[i]) === updates[i]) await fs.writeFile(files[i], originals[i]);
    }
    if (writing) await fs.writeFile(files[index], originals[index]);
    throw error;
  }
}

let updateContract;

async function loadUpdateContract() {
  const { tsImport } = await import("tsx/esm/api");
  const { parsePluginManifest } = await tsImport("../src/plugin-kernel/manifest.ts", import.meta.url);
  const { parseCompatibility, versionPattern } = await tsImport("../src/manager/updates/contract.ts", import.meta.url);
  const { default: ts } = await import("typescript");
  return { parsePluginManifest, parseCompatibility, versionPattern, ts };
}

async function updateDeclaration(bytes, manifest, version) {
  const { parsePluginManifest, parseCompatibility, versionPattern, ts } = await (updateContract ??= loadUpdateContract());
  try {
    parseCompatibility(JSON.parse(bytes.replace(/^\uFEFF/, "")), parsePluginManifest(manifest));
    if (!versionPattern.test(version)) throw new Error("Unsupported release version.");
    // JSON.parse silently accepts duplicate keys. Keep every byte outside the unique version token.
    const source = ts.parseJsonText("update.json", bytes);
    function checkKeys(node) {
      if (ts.isObjectLiteralExpression(node)) {
        const names = node.properties.map(p => p.name.text);
        if (new Set(names).size !== names.length) throw new Error("Duplicate JSON field.");
      }
      ts.forEachChild(node, checkKeys);
    }
    checkKeys(source);
    const token = source.statements[0].expression.properties.find(p => p.name.text === "version").initializer;
    return bytes.slice(0, token.getStart(source)) + JSON.stringify(version) + bytes.slice(token.end);
  } catch (error) {
    throw new Error("Invalid update.json for " + manifest.id + ": " + error.message, { cause: error });
  }
}

/** Plugin releases update their own metadata and explicit profile references, never the host version. */
export async function bumpPluginVersion(root, packageId, version) {
  root = path.resolve(root);
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error("Use a numeric semantic version.");
  const directory = pluginSourceDirectory(root, packageId);
  if (path.dirname(directory) !== path.join(root, "src/plugins")) throw new Error("Invalid plugin package ID.");
  const identity=await readPluginSourceIdentity(directory);
  const compare = (a,b) => { const x=a.split('.').map(Number), y=b.split('.').map(Number); for(let i=0;i<3;i++) if(x[i]!==y[i])return x[i]-y[i]; return 0; };
  if (compare(version, identity.version) <= 0) throw new Error("The new plugin version must increase.");
  if(identity.versionFile!=="rabi.plugin.json") {
    const files=[],originals=[],updates=[];
    for(const name of [...new Set([identity.versionFile,".codex-plugin/plugin.json",".codebuddy-plugin/plugin.json","rabi-plugin.json","plugin.json","package.json","package-lock.json"])]) {
      const file=path.join(directory,name);
      let bytes;try{bytes=await fs.readFile(file,"utf8");}catch(error){if(error.code==="ENOENT")continue;throw error;}
      const value=JSON.parse(bytes);
      if(value.version!==identity.version)throw new Error(`Plugin release versions disagree in ${name}.`);
      if(value.packages?.[""]?.version!==undefined && value.packages[""].version!==identity.version)throw new Error(`Plugin release versions disagree in ${name} root package.`);
      value.version=version;if(value.packages?.[""])value.packages[""].version=version;
      files.push(file);originals.push(bytes);updates.push(JSON.stringify(value,null,2)+"\n");
    }
    if(identity.ecosystem==="local-service") {
      const file=path.join(directory,"pyproject.toml");
      const bytes=await fs.readFile(file,"utf8");
      let inProject=false, found=false;
      const changed=bytes.replace(/^[^\r\n]+/gm,line=>{
        if(/^\s*\[/.test(line)) { inProject=/^\s*\[project\]\s*(?:#.*)?$/.test(line);return line; }
        if(!inProject)return line;
        return line.replace(/^(\s*version\s*=\s*)(["'])([^"'\r\n]+)\2(\s*(?:#.*)?)$/,(_whole,prefix,quote,before,suffix)=>{
          if(found)throw new Error("Service package declares more than one project version.");
          if(before!==identity.version)throw new Error("Service package and plugin release versions disagree.");
          found=true;
          return prefix+quote+version+quote+suffix;
        });
      });
      if(!found)throw new Error("Service package has no declared project version.");
      files.push(file);originals.push(bytes);updates.push(changed);
    }
    await writeVersionFiles(files,originals,updates);
    return {packageId,before:identity.version,version};
  }
  const files = [path.join(directory, "rabi.plugin.json"), path.join(directory, "package.json"), path.join(root, "plugins/profiles/desktop.json"), path.join(root, "plugins/profiles/package-migrations.json")];
  const originals = await Promise.all(files.map(file => fs.readFile(file, "utf8")));
  const [manifest, metadata, profile, migrations] = originals.map(bytes => JSON.parse(bytes));
  if (manifest.id !== packageId || metadata.name !== packageId || manifest.version !== metadata.version || manifest.version !== identity.version) throw new Error("Plugin version metadata is inconsistent.");
  const before = manifest.version;
  if (compare(version, before) <= 0) throw new Error("The new plugin version must increase.");
  const declarationFile = path.join(root, "plugins", "updates", packageId, "update.json");
  const declaration = await readVersionInput(declarationFile);
  const nextDeclaration = declaration === undefined ? undefined : await updateDeclaration(declaration, manifest, version);
  manifest.version = metadata.version = version;
  for (const instance of profile.instances) if (instance.package === packageId && instance.version === before) instance.version = version;
  const migration = migrations.packages.find(item => item.packageId === packageId);
  if (migration && migration.toVersion === before) {
    migration.fromVersions = [...new Set([...migration.fromVersions, before])]; migration.toVersion = version;
  }
  const documents = [manifest, metadata, profile, migrations];
  const updates = documents.map(value => JSON.stringify(value, null, 2) + "\n");
  await writeVersionFiles([...files, declarationFile], [...originals, declaration], [...updates, nextDeclaration]);
  return { packageId, before, version };
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [packageId, version] = process.argv.slice(2);
  if (!packageId || !version) throw new Error("Usage: node scripts/bump-plugin-version.mjs <package-id> <version>");
  console.log(JSON.stringify(await bumpPluginVersion(process.cwd(), packageId, version)));
}
