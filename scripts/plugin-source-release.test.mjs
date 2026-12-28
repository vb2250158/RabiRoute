import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { bumpPluginVersion } from "./bump-plugin-version.mjs";
import { exportPluginSource } from "./export-plugin-source.mjs";
import { rewriteHostApiImports } from "./rewrite-built-host-api-imports.mjs";
import { buildPluginPackages } from "./build-plugin-packages.mjs";

test("a plugin release preserves host and unrelated package versions and migrates only its original references", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"rabi-plugin-release-"));
  try {
    const folder=path.join(root,"src/plugins/io.test.one"); await fs.mkdir(folder,{recursive:true});
    await fs.mkdir(path.join(root,"plugins/profiles"),{recursive:true});
    for(const [file,value] of Object.entries({"package.json":{version:"0.7.0"},"src/plugins/io.test.one/package.json":{name:"io.test.one",version:"0.1.1"},"src/plugins/io.test.one/rabi.plugin.json":{id:"io.test.one",version:"0.1.1"},"plugins/profiles/desktop.json":{instances:[{id:"saved-id",package:"io.test.one",version:"0.1.1",enabled:false,config:{value:12}},{id:"two",package:"io.test.two",version:"0.1.1"}]},"plugins/profiles/package-migrations.json":{schemaVersion:1,packages:[{packageId:"io.test.one",fromVersions:["1.0.0"],toVersion:"0.1.1"}]}}))await fs.writeFile(path.join(root,file),JSON.stringify(value));
    const host=await fs.readFile(path.join(root,"package.json"),"utf8");
    await bumpPluginVersion(root,"io.test.one","0.1.2");
    await assert.rejects(fs.access(path.join(root, "plugins/updates/io.test.one/update.json")), { code: "ENOENT" });
    assert.equal(await fs.readFile(path.join(root,"package.json"),"utf8"),host);
    const profile=JSON.parse(await fs.readFile(path.join(root,"plugins/profiles/desktop.json"),"utf8"));
    assert.deepEqual(profile.instances[0],{id:"saved-id",package:"io.test.one",version:"0.1.2",enabled:false,config:{value:12}});
    assert.equal(profile.instances[1].version,"0.1.1");
    const migrations=JSON.parse(await fs.readFile(path.join(root,"plugins/profiles/package-migrations.json"),"utf8"));
    assert.deepEqual(migrations.packages[0],{packageId:"io.test.one",fromVersions:["1.0.0","0.1.1"],toVersion:"0.1.2"});
    await assert.rejects(bumpPluginVersion(root,"io.test.one","0.1.1"),/increase/);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

async function declaredPlugin(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-plugin-version-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = "io.test.one", version = "0.1.1";
  const source = path.join(root, "src/plugins", id);
  const declaration = path.join(root, "plugins/updates", id, "update.json");
  const rules = { schemaVersion: 1, pluginId: id, version, host: ">=0.15.254 <0.16.0",
    providers: { "example.speech@1": { id: "io.test.speech", range: ">=0.1.1" } },
    features: { "example.speech@1": "Read a 0.1.1 event" }, components: [{ id: "node", range: ">=22.0.0" }] };
  const entries = [
    [path.join(source, "rabi.plugin.json"), { schemaVersion: 2, id, version, optional: ["example.speech@1"],
      entries: { manager: { execution: "in_process", module: "./manager.mjs" } } }],
    [path.join(source, "package.json"), { name: id, version }],
    [path.join(root, "plugins/profiles/desktop.json"), { instances: [{ id, package: id, version }] }],
    [path.join(root, "plugins/profiles/package-migrations.json"), { packages: [{ packageId: id, fromVersions: [], toVersion: version }] }]
  ];
  for (const [file, value] of entries) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  }
  await fs.mkdir(path.dirname(declaration), { recursive: true });
  const original = "\uFEFF" + JSON.stringify(rules, null, 2).replaceAll("\n", "\r\n") + "\r\n";
  await fs.writeFile(declaration, original);
  const metadata = () => Promise.all(entries.map(([file]) => fs.readFile(file, "utf8")));
  return { declaration, rules, original, metadata, manifest: entries[0][0], profile: entries[2][0],
    bump: (target = "0.1.2") => bumpPluginVersion(root, id, target) };
}

test("a declared release updates the exact version token and preserves every other publisher constraint", async t => {
  const f = await declaredPlugin(t);
  await f.bump();
  assert.equal(await fs.readFile(f.declaration, "utf8"), f.original.replace('"version": "0.1.1"', '"version": "0.1.2"'));
});

test("a stale, ambiguous or malformed update declaration blocks all version writes", async t => {
  const f = await declaredPlugin(t), base = await f.metadata(), rules = f.rules;
  await assert.rejects(f.bump("1000000000.0.0"), /update\.json/);
  assert.deepEqual(await f.metadata(), base);
  assert.equal(await fs.readFile(f.declaration, "utf8"), f.original);
  for (const raw of [
    "{", "null", JSON.stringify({ ...rules, schemaVersion: 2 }), JSON.stringify({ ...rules, pluginId: "io.test.other" }),
    JSON.stringify({ ...rules, version: "0.1.0" }), JSON.stringify({ ...rules, host: ">0.15.255 <0.15.256" }),
    JSON.stringify({ ...rules, features: { "unknown.feature@1": "Not in this manifest" } }),
    JSON.stringify(rules).replace('"version":', '"\\u0076ersion":"0.1.0","version":'),
    JSON.stringify(rules).replace('"range":', '"range":"0.0.1","range":')
  ]) {
    await fs.writeFile(f.declaration, raw);
    await assert.rejects(f.bump(), /update\.json/);
    assert.deepEqual(await f.metadata(), base);
    assert.equal(await fs.readFile(f.declaration, "utf8"), raw);
  }
});

for (const missing of [false, true]) {
  test("concurrent declaration " + (missing ? "creation" : "replacement") + " preserves the other writer and undoes the release", async t => {
    const f = await declaredPlugin(t), base = await f.metadata();
    if (missing) await fs.unlink(f.declaration);
    const latest = JSON.stringify({ ...f.rules, host: "0.15.266" });
    const write = fs.writeFile.bind(fs);
    let changed = false;
    t.mock.method(fs, "writeFile", async (file, ...args) => {
      await write(file, ...args);
      if (!changed && path.basename(file) === "rabi.plugin.json") {
        changed = true;
        await write(f.declaration, latest);
      }
    });
    await assert.rejects(f.bump(), /inputs changed/);
    assert.equal(changed, true);
    assert.equal(await fs.readFile(f.declaration, "utf8"), latest);
    assert.deepEqual(await f.metadata(), base);
  });
}

test("a concurrent profile edit aborts the release and preserves subsequent edits to completed files", async t => {
  const f = await declaredPlugin(t), base = await f.metadata(), write = fs.writeFile.bind(fs);
  const manifest = JSON.stringify({ ...JSON.parse(base[0]), permissions: [] });
  const profile = JSON.stringify({ ...JSON.parse(base[2]), readyRequires: [] });
  let changed = false;
  t.mock.method(fs, "writeFile", async (file, ...args) => {
    await write(file, ...args);
    if (!changed && file === f.manifest) {
      changed = true;
      await write(file, manifest);
      await write(f.profile, profile);
    }
  });
  await assert.rejects(f.bump(), /inputs changed/);
  assert.equal(changed, true);
  assert.deepEqual(await f.metadata(), [manifest, base[1], profile, base[3]]);
  assert.equal(await fs.readFile(f.declaration, "utf8"), f.original);
});

test("a partially written update declaration and prior release files are restored together", async t => {
  const f = await declaredPlugin(t), base = await f.metadata(), write = fs.writeFile.bind(fs);
  let failed = false;
  t.mock.method(fs, "writeFile", async (file, ...args) => {
    if (file === f.declaration && !failed) {
      failed = true;
      await write(file, "{");
      throw new Error("interrupted write");
    }
    return write(file, ...args);
  });
  await assert.rejects(f.bump(), /interrupted write/);
  assert.equal(await fs.readFile(f.declaration, "utf8"), f.original);
  assert.deepEqual(await f.metadata(), base);
});

test("source export keeps public defaults and implementation but excludes local credentials, saves and build outputs",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"rabi-plugin-export-"));
  const target=root+"-export";
  try{
    const folder=path.join(root,"src/plugins/io.test.one");await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(path.join(root,"LICENSE"),"MIT");
    for(const [file,value] of Object.entries({"rabi.plugin.json":'{"id":"io.test.one","version":"0.1.1"}',"route-config.json":'{"default":"localhost"}',"config.json":'{"token":"private-test-value"}',"credentials.json":"private",".env":"private",".env.example":"TOKEN=change-me","src/owner.ts":"export const owner=true;","data/save.json":"private","node_modules/dependency/index.js":"private","web/node_modules/nested.json":"private"})){
      const dest=path.join(folder,file);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,value);
    }
    await exportPluginSource(root,"io.test.one",target);
    assert.equal(await fs.readFile(path.join(target,"route-config.json"),"utf8"),'{"default":"localhost"}');
    assert.equal(await fs.readFile(path.join(target,"src/owner.ts"),"utf8"),"export const owner=true;");
    assert.equal(await fs.readFile(path.join(target,".env.example"),"utf8"),"TOKEN=change-me");
    for(const file of ["config.json","credentials.json",".env","data/save.json","node_modules/dependency/index.js","web/node_modules/nested.json"])await assert.rejects(fs.access(path.join(target,file)));
    await assert.rejects(exportPluginSource(root,"io.test.one",target),/already exists/);
  }finally{await fs.rm(root,{recursive:true,force:true});await fs.rm(target,{recursive:true,force:true});}
});

test("compiled host API references resolve to the same native owner namespace",()=>{
 const root=path.resolve("candidate/dist"), file=path.join(root,"plugins/io.test.one/src/implementation.js");
 const result=rewriteHostApiImports('import { read } from "@rabiroute/host-api/shared/owner";',file,root);
 assert.equal(path.resolve(path.dirname(file),result.match(/from "([^"]+)"/)[1]),path.join(root,"shared/owner.js"));
 assert.throws(()=>rewriteHostApiImports('import "@rabiroute/host-api/../../private";',file,root),/escapes/);
});

test("export and runtime build exclude private artifacts but retain auth implementation and public definitions", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-public-artifacts-"));
  const target = root + "-export";
  const source = path.join(root, "src/plugins/io.test.public");
  const publicFiles = {
    "rabi.plugin.json": JSON.stringify({schemaVersion: 2, id: "io.test.public", version: "1.0.0", entries: {manager: {execution: "in_process", module: "./manager.mjs"}}, provides: [], requires: [], optional: [], permissions: []}),
    "manager.mjs": "export function activate() {}\n",
    "src/auth/owner.ts": "export const owner = true;\n",
    "src/auth/owner.py": "OWNER = True\n",
    "schemas/auth.schema.json": '{"type":"object","properties":{"token":{"type":"string"}}}',
    "examples/credentials.example.json": '{"token":"REPLACE_ME"}',
    "examples/settings.local.example.json": '{"token":"REPLACE_ME"}',
    "defaults/settings.json": '{"endpoint":"http://localhost"}',
    "config.default.json": '{"token":""}',
    ".env.example": "TOKEN=REPLACE_ME\n"
  };
  const privateFiles = ["private.pem", "auth.key", "nested/CLIENT.PEM", "nested/client.pfx", "nested/signing.p8", "nested/login.sqlite", "nested/login.sqlite-wal", "nested/session.sqlite3-journal", "nested/state.db-shm", ".venv/pyvenv.cfg", "tools/.venv/pyvenv.cfg", "python/__pycache__/owner.pyc", "owner.pyo"];
  try {
    await fs.mkdir(source, {recursive: true});
    await fs.writeFile(path.join(root, "LICENSE"), "MIT\n");
    for (const [file, contents] of Object.entries(publicFiles)) {
      await fs.mkdir(path.dirname(path.join(source, file)), {recursive: true});
      await fs.writeFile(path.join(source, file), contents);
    }
    for (const file of privateFiles) {
      await fs.mkdir(path.dirname(path.join(source, file)), {recursive: true});
      await fs.writeFile(path.join(source, file), "fake private fixture; no real credential");
    }
    await fs.mkdir(path.join(root, "plugins/profiles"), {recursive: true});
    await fs.writeFile(path.join(root, "plugins/profiles/desktop.json"), JSON.stringify({schemaVersion: 2, readyRequires: [], instances: [{id: "public", package: "io.test.public", version: "1.0.0", enabled: true, config: {}, grants: []}]}));
    await fs.mkdir(path.join(root, "plugins/contracts/plugin-sdk"), {recursive: true});
    await fs.writeFile(path.join(root, "plugins/contracts/plugin-sdk/index.mjs"), "export const definePlugin = value => value;\n");
    await assert.rejects(exportPluginSource(root, "io.test.public", path.join(root, "..candidate")), /outside/);
    await exportPluginSource(root, "io.test.public", target);
    const built = await buildPluginPackages(root);
    const runtime = path.join(built.packagesRoot, "io.test.public/1.0.0");
    for (const output of [target, runtime]) {
      for (const [file, contents] of Object.entries(publicFiles)) assert.equal(await fs.readFile(path.join(output, file), "utf8"), contents, file);
      for (const file of privateFiles) await assert.rejects(fs.access(path.join(output, file)), {code: "ENOENT"}, file);
    }
    const evidence = JSON.parse(await fs.readFile(path.join(built.outputRoot, "build-evidence.json"), "utf8"));
    for (const file of privateFiles) assert.equal(evidence.inputs.files.some(item => item.path === `src/plugins/io.test.public/${file}`), false, file);
    for (const file of privateFiles) assert.equal(await fs.readFile(path.join(source, file), "utf8"), "fake private fixture; no real credential");
  } finally {
    await fs.rm(root, {recursive: true, force: true});
    await fs.rm(target, {recursive: true, force: true});
  }
});

test("external Codex releases align the authoritative manifest and npm metadata without touching the host", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-codex-release-"));
  try {
    const directory = path.join(root, "src/plugins/rabi-codex-context");
    await fs.mkdir(path.join(directory, ".codex-plugin"), {recursive: true});
    const host = '{"name":"host","version":"0.7.0"}\n';
    await fs.writeFile(path.join(root, "package.json"), host);
    for (const [file, document] of Object.entries({
      ".codex-plugin/plugin.json": {name: "rabi-codex-context", version: "0.4.0", description: "Public context integration"},
      "package.json": {name: "rabi-codex-context", version: "0.4.0"},
      "package-lock.json": {name: "rabi-codex-context", version: "0.4.0", packages: {"": {name: "rabi-codex-context", version: "0.4.0"}}}
    })) await fs.writeFile(path.join(directory, file), JSON.stringify(document));
    const shadow = path.join(root, "plugins/updates/rabi-codex-context/update.json");
    await fs.mkdir(path.dirname(shadow), { recursive: true });
    await fs.writeFile(shadow, "external publisher owns this file");
    await bumpPluginVersion(root, "rabi-codex-context", "0.4.1");
    assert.equal(await fs.readFile(shadow, "utf8"), "external publisher owns this file");
    for (const file of [".codex-plugin/plugin.json", "package.json", "package-lock.json"]) assert.equal(JSON.parse(await fs.readFile(path.join(directory, file), "utf8")).version, "0.4.1");
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, "package-lock.json"), "utf8")).packages[""].version, "0.4.1");
    await fs.writeFile(path.join(directory, ".codex-plugin/plugin.json"), JSON.stringify({name: "rabi-codex-context", version: "0.3.0"}));
    await assert.rejects(bumpPluginVersion(root, "rabi-codex-context", "0.4.2"), /versions disagree/);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8")).version, "0.4.1");
    assert.equal(await fs.readFile(path.join(root, "package.json"), "utf8"), host);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("local-service releases update only project.version and reject a missing authoritative project version", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-service-release-"));
  try {
    const directory = path.join(root, "src/plugins/rabi-speech");
    await fs.mkdir(directory, {recursive: true});
    const manifest = JSON.stringify({id: "rabi-speech", kind: "local-service", version: "0.1.1"});
    const host = '{"version":"0.7.0"}\n';
    await fs.writeFile(path.join(root, "package.json"), host);
    await fs.writeFile(path.join(directory, "rabi-plugin.json"), manifest);
    await fs.writeFile(path.join(directory, "pyproject.toml"), "[project]\nname = 'rabi-speech'\nversion = '0.1.1' # release\n\n[tool.fixture]\nversion = '9.9.9'\n");
    await bumpPluginVersion(root, "rabi-speech", "0.1.2");
    assert.equal(await fs.readFile(path.join(directory, "pyproject.toml"), "utf8"), "[project]\nname = 'rabi-speech'\nversion = '0.1.2' # release\n\n[tool.fixture]\nversion = '9.9.9'\n");
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, "rabi-plugin.json"), "utf8")).version, "0.1.2");
    const missing = '[project]\nname = "rabi-speech"\n\n[tool.fixture]\nversion = "0.1.2"\n';
    await fs.writeFile(path.join(directory, "pyproject.toml"), missing);
    await assert.rejects(bumpPluginVersion(root, "rabi-speech", "0.1.3"), /project version/);
    assert.equal(await fs.readFile(path.join(directory, "pyproject.toml"), "utf8"), missing);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, "rabi-plugin.json"), "utf8")).version, "0.1.2");
    assert.equal(await fs.readFile(path.join(root, "package.json"), "utf8"), host);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
});

test("an Agent release publishes its supported controls on the first activation", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-adapter-metadata-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sdk = path.join(root, "node_modules", "@rabiroute", "plugin-sdk");
  await fs.mkdir(sdk, { recursive: true });
  await fs.writeFile(path.join(sdk, "package.json"), JSON.stringify({ main: "./index.mjs" }));
  const original = new URL("../plugins/contracts/plugin-sdk/index.mjs", import.meta.url);
  await fs.writeFile(path.join(sdk, "index.mjs"), "export * from " + JSON.stringify(original.href));

  for (const name of ["cursor-cli", "astrbot", "grok-bot", "trae", "device-agent"]) {
    const pluginId = "io.rabiroute.agent." + name;
    const source = new URL("../src/plugins/" + pluginId + "/", import.meta.url);
    const dir = path.join(root, name);
    await fs.mkdir(dir);
    for (const file of ["manager.mjs", "agent-adapter.json"]) {
      await fs.copyFile(new URL(file, source), path.join(dir, file));
    }
    // Keep registration real without starting external processes or syncing skills.
    await fs.writeFile(path.join(dir, "manager-runtime.mjs"), [
      "export const hostModules = [];",
      "export const createImplementation = () => ({ createManager: () => ({ operations: {} }) });"
    ].join("\n"));
    const { activate } = await import(pathToFileURL(path.join(dir, "manager.mjs")).href);
    const descriptor = JSON.parse(await fs.readFile(path.join(dir, "agent-adapter.json"), "utf8"));
    const host = { prepareModules() {}, manager: { rootDir: dir, packageRoot: dir } };
    const services = new Map([["host.agent-adapters@1", host]]);
    const contributions = [];
    await activate({
      identity: { host: "manager", instanceId: "agent:" + name },
      lifecycle: { signal: new AbortController().signal },
      services: { require: key => services.get(key), provide: (key, value) => services.set(key, value) },
      contributions: { register: item => contributions.push(item) },
      effects: { add() {}, adopt() {} }, publication: { add() {} }
    });
    const adapter = contributions.find(item => item.kind === "agent-adapter").value;
    assert.equal(adapter.capability, descriptor.capability);
    assert.equal(services.get(adapter.capability).manifest, adapter.manifest);
    const { capabilities, agentStateReporting } = adapter.manifest;
    assert.deepEqual(capabilities.agentServices, descriptor.agentServices);
    if (name === "device-agent") assert.equal(capabilities.executionControls.selfManagedRuntime, true);
    else assert.equal(agentStateReporting, true, pluginId);
    if (name === "cursor-cli") assert.deepEqual(capabilities.rabiEnhancements, [{ id: "skills", label: "Skills" }]);
  }
});
