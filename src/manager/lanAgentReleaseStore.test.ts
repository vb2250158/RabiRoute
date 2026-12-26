import assert from "node:assert/strict";
import { createHash, sign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LanAgentReleaseStore, LanAgentReleaseSelectionConflictError, lanAgentReleaseManifestDigest, verifyLanAgentReleaseManifest } from "./lanAgentReleaseStore.js";

function desktopFixture(root: string, name: string, version: string) {
  const agent = path.join(root, name); writeAgent(agent);
  fs.writeFileSync(path.join(agent, 'package.json'), JSON.stringify({ version }));
  fs.mkdirSync(path.join(agent, 'dist/native'), { recursive: true });
  fs.writeFileSync(path.join(agent, 'dist/native/RabiAgent.Computer.exe'), 'synthetic non-executable resource '+version);
  return agent;
}

test('Qt-only desktop selections CAS the complete resource pair without importing or selecting an SDK',()=>{
 const root=temporaryDirectory('rabi-desktop-qt-cas-');
 try{
  const store=new LanAgentReleaseStore({rootDir:root}),a={id:'io.test.qt',version:'1',revision:'a'.repeat(64)},b={...a,version:'2',revision:'b'.repeat(64)};
  const first=store.selectDesktopResourceRelease(null,0,a);assert.equal(first.revision,1);assert.deepEqual(first.qtPackageRef,a);assert.equal(first.digest,null);
  const second=store.selectDesktopResourceRelease(null,1,b);assert.equal(second.revision,2);assert.deepEqual(second.qtPackageRef,b);
  assert.deepEqual(store.selectDesktopResourceRelease(null,1,b),second,'readback must match Qt as well as Native');
  assert.throws(()=>store.selectDesktopResourceRelease(null,1,a),{code:'COMPUTER_DESKTOP_REVISION_CONFLICT'});
  const reopened=new LanAgentReleaseStore({rootDir:root});assert.deepEqual(reopened.desktopResourceSelection(),second);
  const reset=reopened.selectDesktopResourceRelease(null,2,null);assert.equal(reset.revision,3);assert.equal(reset.qtPackageRef,undefined);
  assert.equal(fs.existsSync(path.join(root,'data/lan-agent-release-signing-key.json')),false);assert.equal(fs.existsSync(path.join(root,'data/lan-agent-releases/common.json')),false);assert.equal(fs.existsSync(path.join(root,'data/lan-agent-releases/selections.json')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('desktop resource selection persists across reopen, uses local CAS and reconciles the original committed revision',()=>{
 const root=temporaryDirectory('rabi-desktop-selection-');
 try {
  const a=desktopFixture(root,'a','0.4.1'),b=desktopFixture(root,'b','0.4.2'),store=new LanAgentReleaseStore({rootDir:root,agentRoot:a});
  assert.deepEqual(store.desktopResourceSelection(),{revision:0,digest:null,version:'builtin'});
  assert.equal(fs.existsSync(path.join(root,'data/lan-agent-release-signing-key.json')),false);
  const common=store.publication();store.publishCommonRelease(common.releaseDigest);
  const first=store.importRelease(a),second=store.importRelease(b);store.assignRelease('untouched-node',first.releaseDigest,common.releaseDigest);
  const commonPath=path.join(root,'data/lan-agent-releases/common.json'),nodesPath=path.join(root,'data/lan-agent-releases/selections.json');
  const commonBefore=fs.readFileSync(commonPath),nodesBefore=fs.readFileSync(nodesPath);
  const selected=store.selectDesktopResourceRelease(second.releaseDigest,0);assert.deepEqual(selected,{revision:1,digest:second.releaseDigest,version:'0.4.2'});
  const selectionPath=path.join(root,'data/lan-agent-releases/desktop.json'),before=fs.readFileSync(selectionPath),stat=fs.statSync(selectionPath);
  const reopened=new LanAgentReleaseStore({rootDir:root,agentRoot:a});assert.deepEqual(reopened.desktopResourceSelection(),selected);
  assert.deepEqual(reopened.selectDesktopResourceRelease(second.releaseDigest,0),selected,'lost acknowledgement reconciles the same expected+1 commit');
  assert.deepEqual(reopened.selectDesktopResourceRelease(second.releaseDigest,1),selected,'already selected resource is not rewritten');
  assert.deepEqual(fs.readFileSync(selectionPath),before);assert.equal(fs.statSync(selectionPath).mtimeMs,stat.mtimeMs);
  assert.throws(()=>reopened.selectDesktopResourceRelease(first.releaseDigest,0),{code:'COMPUTER_DESKTOP_REVISION_CONFLICT'});
  const next=reopened.selectDesktopResourceRelease(first.releaseDigest,1);assert.equal(next.revision,2);assert.equal(next.digest,first.releaseDigest);
  assert.deepEqual(fs.readFileSync(commonPath),commonBefore);assert.deepEqual(fs.readFileSync(nodesPath),nodesBefore);
  assert.equal(reopened.publication('untouched-node').releaseDigest,first.releaseDigest);assert.equal(reopened.publication().releaseDigest,common.releaseDigest);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('damaged desktop selection is local and never replaced by a new selection or SDK publication',()=>{
 const root=temporaryDirectory('rabi-desktop-selection-invalid-');
 try{
  const agent=desktopFixture(root,'package','0.4.1'),store=new LanAgentReleaseStore({rootDir:root,agentRoot:agent}),common=store.publication();store.publishCommonRelease(common.releaseDigest);
  const imported=store.importRelease(agent);store.assignRelease('healthy-node',imported.releaseDigest,common.releaseDigest);store.selectDesktopResourceRelease(imported.releaseDigest,0);
  const file=path.join(root,'data/lan-agent-releases/desktop.json'),valid=JSON.parse(fs.readFileSync(file,'utf8'));
  for(const value of ['{broken',JSON.stringify({...valid,version:'wrong'}),JSON.stringify({...valid,revision:0}),JSON.stringify({...valid,digest:'a'.repeat(64)})]){
   fs.writeFileSync(file,value);assert.throws(()=>store.desktopResourceSelection(),{code:'COMPUTER_DESKTOP_SELECTION_INVALID'});
   assert.throws(()=>store.selectDesktopResourceRelease(imported.releaseDigest,0),{code:'COMPUTER_DESKTOP_SELECTION_INVALID'});assert.equal(fs.readFileSync(file,'utf8'),value);
   assert.equal(store.publication().releaseDigest,common.releaseDigest);assert.equal(store.publication('healthy-node').releaseDigest,imported.releaseDigest);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('desktop selection verification never creates a missing signing key',()=>{
 const root=temporaryDirectory('rabi-desktop-selection-key-');
 try{
  const agent=desktopFixture(root,'package','0.4.1'),store=new LanAgentReleaseStore({rootDir:root,agentRoot:agent}),imported=store.importRelease(agent);
  const key=path.join(root,'data/lan-agent-release-signing-key.json'),pointer=path.join(root,'data/lan-agent-releases/desktop.json');fs.unlinkSync(key);
  assert.deepEqual(store.desktopResourceSelection(),{revision:0,digest:null,version:'builtin'});
  assert.throws(()=>store.selectDesktopResourceRelease(imported.releaseDigest,0));assert.equal(fs.existsSync(pointer),false);assert.equal(fs.existsSync(key),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

function temporaryDirectory(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeAgent(root: string): void {
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "rabi-agent", version: "0.9.1" }));
  fs.writeFileSync(path.join(root, "rabi-agent.mjs"), "export const version = '0.9.1';\n");
  fs.writeFileSync(path.join(root, "lib", "worker.mjs"), "export const worker = true;\n");
  fs.writeFileSync(path.join(root, "ignored.txt"), "ignored\n");
  fs.mkdirSync(path.join(root, "desktop"));
  fs.copyFileSync(new URL("../../apps/rabi-agent/desktop/rabi-agent.ico", import.meta.url), path.join(root, "desktop", "rabi-agent.ico"));
  fs.writeFileSync(path.join(root, "desktop", "unpublished.ico"), "not a release asset");
}

test("signed Agent releases include the three branded native hosts but exclude build caches", () => {
  const root = temporaryDirectory("rabi-native-release-");
  try {
    const agentRoot = path.join(root, "agent"); writeAgent(agentRoot);
    const native = path.join(agentRoot, "dist/native"); fs.mkdirSync(native, { recursive: true });
    const names = ["RabiAgent.Terminal.exe", "RabiAgent.Computer.exe", "RabiAgent.Tray.exe"];
    for (const name of [...names, "unpublished.exe", `tray-${"a".repeat(64)}.exe`]) fs.writeFileSync(path.join(native, name), `fixture:${name}`);
    fs.writeFileSync(path.join(agentRoot, "package-lock.json"), '{"lockfileVersion":3}');
    fs.writeFileSync(path.join(agentRoot, "desktop/start-windows.ps1"), "# Windows source entry");
    fs.mkdirSync(path.join(agentRoot, "windows-runtime"));
    fs.writeFileSync(path.join(agentRoot, "windows-runtime/architecture-specific.mjs"), "must not enter the generic release");
    fs.mkdirSync(path.join(agentRoot, "runtime/backend/src"), { recursive: true });
    fs.writeFileSync(path.join(agentRoot, "runtime/backend/src/worker.js"), "export const generated = true;");
    fs.writeFileSync(path.join(agentRoot, "runtime/agent-profile.json"), '{"instances":[]}');
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const manifest = store.manifest();
    assert.deepEqual(manifest.files.filter(file => file.path.endsWith(".exe")).map(file => file.path).sort(), names.map(name => `dist/native/${name}`).sort());
    assert.equal(verifyLanAgentReleaseManifest(manifest, manifest.publicKeySha256), true);
    assert.equal(manifest.files.some(file => file.path.startsWith("windows-runtime/")), false);
    assert.equal(manifest.files.some(file => file.path === "desktop/start-windows.ps1"), true);
    assert.equal(manifest.files.some(file => file.path === "package-lock.json"), true);
    assert.equal(manifest.files.some(file => file.path === "runtime/backend/src/worker.js"), true);
    assert.equal(manifest.files.some(file => file.path === "runtime/agent-profile.json"), true);
    for (const name of names) assert.equal(store.readAsset(manifest.version, "node", `dist/native/${name}`).toString(), `fixture:${name}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an explicit common publication preserves original signed URLs and survives a different Manager package", () => {
  const root = temporaryDirectory("rabi-common-publication-");
  try {
    const oldRoot = path.join(root, "old-package"), nextRoot = path.join(root, "next-package");
    writeAgent(oldRoot); writeAgent(nextRoot);
    fs.writeFileSync(path.join(nextRoot, "lib/worker.mjs"), "export const nextRelease = true;\n");
    const oldStore = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot });
    oldStore.publication(); // Create the fixture signing identity before capturing its published manifest.
    const original = oldStore.manifest(), digest = lanAgentReleaseManifestDigest(original);
    const nextStore = new LanAgentReleaseStore({ rootDir: root, agentRoot: nextRoot });
    const next = nextStore.manifest();
    assert.notEqual(lanAgentReleaseManifestDigest(next), digest);
    assert.deepEqual(oldStore.publishCommonRelease(digest), { version: original.version, releaseDigest: digest });
    const record = JSON.parse(fs.readFileSync(path.join(root, "data/lan-agent-releases/common.json"), "utf8"));
    assert.equal(record.agentRoot, fs.realpathSync(oldRoot));
    assert.deepEqual(record.manifest, original);
    assert.deepEqual(nextStore.manifest(), original);
    assert.deepEqual(nextStore.manifest("unassigned-node"), original);
    for (const file of original.files) {
      assert.equal(new URL(file.downloadUrl, "http://localhost").search, "");
      assert.deepEqual(nextStore.readAsset(original.version, "node", file.path), fs.readFileSync(path.join(oldRoot, file.path)));
    }
    const selected = nextStore.importRelease(nextRoot);
    assert.notEqual(selected.releaseDigest, digest);
    nextStore.assignRelease("selected-node", selected.releaseDigest, digest);
    assert.equal(nextStore.publication("selected-node").releaseDigest, selected.releaseDigest);
    assert.equal(nextStore.readAsset(original.version, "node", "lib/worker.mjs", "selected-node").toString(), "export const nextRelease = true;\n");
    assert.deepEqual(nextStore.manifest(), original);
    const advanced = nextStore.publishCommonRelease(digest);
    assert.equal(advanced.releaseDigest, lanAgentReleaseManifestDigest(next));
    assert.deepEqual(new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot }).manifest(), next);
    assert.equal(nextStore.publication("selected-node").releaseDigest, selected.releaseDigest);
    assert.equal(nextStore.readAsset(next.version, "node", "lib/worker.mjs").toString(), "export const nextRelease = true;\n");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("common publication CAS and candidate failures never replace the selected original", () => {
  const root = temporaryDirectory("rabi-common-publication-cas-");
  try {
    const oldRoot = path.join(root, "old-package"), nextRoot = path.join(root, "next-package"); writeAgent(oldRoot); writeAgent(nextRoot);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot });
    const digest = store.publication().releaseDigest; store.publishCommonRelease(digest);
    const file = path.join(root, "data/lan-agent-releases/common.json"), before = fs.readFileSync(file);
    const nextStore = new LanAgentReleaseStore({ rootDir: root, agentRoot: nextRoot });
    assert.throws(() => nextStore.publishCommonRelease("f".repeat(64)), LanAgentReleaseSelectionConflictError);
    assert.deepEqual(fs.readFileSync(file), before);
    fs.unlinkSync(path.join(nextRoot, "rabi-agent.mjs"));
    assert.throws(() => nextStore.publishCommonRelease(digest), /missing/);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(store.publication().releaseDigest, digest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an installed Host serves its newer signed node package while retaining explicit node assignments", () => {
  const root = temporaryDirectory("rabi-installed-common-update-");
  try {
    const oldRoot = desktopFixture(root, "old-package", "0.2.12");
    const nextRoot = desktopFixture(root, "new-package", "0.4.35");
    const original = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot, immutablePackage: true });
    const previous = original.publication();
    original.publishCommonRelease(previous.releaseDigest);
    const pinned = original.importRelease(oldRoot);
    original.assignRelease("pinned-node", pinned.releaseDigest, previous.releaseDigest);
    const saved = fs.readFileSync(path.join(root, "data/lan-agent-releases/common.json"));

    const installed = new LanAgentReleaseStore({ rootDir: root, agentRoot: nextRoot, immutablePackage: true });
    assert.equal(installed.commonVersion(), "0.4.35");
    const manifest = installed.manifest();
    assert.equal(manifest.version, "0.4.35");
    assert.equal(verifyLanAgentReleaseManifest(manifest, original.manifest().publicKeySha256), true);
    assert.equal(installed.manifest("new-node").version, manifest.version);
    assert.equal(installed.readAsset(manifest.version, "node", "dist/native/RabiAgent.Computer.exe").toString(), "synthetic non-executable resource 0.4.35");
    assert.equal(installed.publication("pinned-node").releaseDigest, pinned.releaseDigest);
    assert.equal(installed.readAsset("0.2.12", "node", "dist/native/RabiAgent.Computer.exe", "pinned-node").toString(), "synthetic non-executable resource 0.2.12");
    assert.deepEqual(fs.readFileSync(path.join(root, "data/lan-agent-releases/common.json")), saved);
    assert.deepEqual(installed.publishCommonRelease(installed.publication().releaseDigest), installed.publication());
    const rolledBack = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot, immutablePackage: true });
    assert.equal(rolledBack.packagedVersion(), "0.2.12");
    assert.equal(rolledBack.commonVersion(), "0.4.35");
    assert.equal(rolledBack.manifest().version, manifest.version);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("node directory metadata matches the packaged signer without scanning release assets", t => {
  const root = temporaryDirectory("rabi-node-directory-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentRoot = desktopFixture(root, "bundled", "0.4.35");
  const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, immutablePackage: true });
  const meta = store.commonDirectoryInfo();
  const manifest = store.manifest();
  assert.deepEqual(meta, { version: manifest.version, publicKeySha256: manifest.publicKeySha256 });
  fs.unlinkSync(path.join(agentRoot, "rabi-agent.mjs"));
  const reopened = new LanAgentReleaseStore({ rootDir: root, agentRoot });
  assert.deepEqual(reopened.commonDirectoryInfo(), meta);
  assert.throws(() => reopened.manifest());
});

test("a Host-only rollout keeps the selected signed assets and skips reconnect updates for unassigned nodes", t => {
  const root = temporaryDirectory("rabi-host-only-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = desktopFixture(root, "selected", "0.2.12");
  const next = desktopFixture(root, "bundled", "0.4.35");
  const first = new LanAgentReleaseStore({ rootDir: root, agentRoot: old, immutablePackage: true });
  const selected = first.publishCommonRelease(first.publication().releaseDigest);
  const pinned = first.importRelease(old);
  first.assignRelease("pinned", pinned.releaseDigest, selected.releaseDigest);
  const policy = path.join(root, "data/lan-agent-releases/host-policy.json");
  const options = { rootDir: root, agentRoot: next, immutablePackage: true, hostReleaseId: "host-a" };
  fs.writeFileSync(policy, JSON.stringify({ schemaVersion: 1, hostReleaseId: "host-a", retainCommonReleaseDigest: selected.releaseDigest }));
  const held = new LanAgentReleaseStore(options);
  assert.equal(held.packagedVersion(), "0.4.35");
  assert.equal(held.commonVersion(), "0.2.12");
  assert.equal(held.commonDirectoryInfo().version, "0.2.12");
  assert.deepEqual(held.publication(), selected);
  assert.equal(held.connectionPublication("ordinary"), undefined);
  assert.deepEqual(held.connectionPublication("pinned"), pinned);
  assert.equal(held.readAsset("0.2.12", "node", "dist/native/RabiAgent.Computer.exe").toString(), "synthetic non-executable resource 0.2.12");
  const other = new LanAgentReleaseStore({ ...options, hostReleaseId: "host-b" });
  assert.equal(other.connectionPublication("ordinary")?.version, "0.4.35");
  fs.writeFileSync(policy, JSON.stringify({ schemaVersion: 1, hostReleaseId: "host-a", candidateHostReleaseId: "host-b", retainCommonReleaseDigest: selected.releaseDigest }));
  for (const hostReleaseId of ["host-a", "host-b"]) {
    const duringSwitch = new LanAgentReleaseStore({ ...options, hostReleaseId });
    assert.equal(duringSwitch.connectionPublication("ordinary"), undefined);
    assert.deepEqual(duringSwitch.connectionPublication("pinned"), pinned);
  }
  const unrelated = new LanAgentReleaseStore({ ...options, hostReleaseId: "host-c" });
  assert.equal(unrelated.connectionPublication("ordinary")?.version, "0.4.35");
  fs.unlinkSync(policy);
  const resumed = new LanAgentReleaseStore(options);
  assert.equal(resumed.connectionPublication("ordinary")?.version, "0.4.35");
  const advanced = held.publishCommonRelease(selected.releaseDigest);
  assert.deepEqual(held.connectionPublication("ordinary"), advanced);
  assert.deepEqual(held.publication("pinned"), pinned);
});

test("signed common metadata is read once until its file or signing identity changes", t => {
  const root = temporaryDirectory("rabi-common-cache-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentRoot = desktopFixture(root, "selected", "0.4.35");
  const owner = new LanAgentReleaseStore({ rootDir: root, agentRoot });
  const selected = owner.publishCommonRelease(owner.publication().releaseDigest);
  const installed = new LanAgentReleaseStore({ rootDir: root, agentRoot, immutablePackage: true });
  const file = path.join(root, "data/lan-agent-releases/common.json");
  const original = fs.readFileSync(file);
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", ((...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === file) ++reads;
    return (read as (...args: Parameters<typeof fs.readFileSync>) => ReturnType<typeof fs.readFileSync>)(...args);
  }) as typeof fs.readFileSync);
  for (let i = 0; i < 50; i++) assert.deepEqual(installed.publication(), selected);
  assert.equal(reads, 1);
  assert(Object.isFrozen(installed.manifest().files[0]));
  const corrupt = JSON.parse(original.toString());
  corrupt.manifest.version = "0.4.36";
  fs.writeFileSync(file + ".tmp", JSON.stringify(corrupt));
  fs.renameSync(file + ".tmp", file);
  assert.throws(() => installed.manifest(), /signature mismatch/);
  fs.writeFileSync(file, original);
  assert.deepEqual(installed.publication(), selected);
  const key = path.join(root, "data/lan-agent-release-signing-key.json");
  fs.unlinkSync(key);
  assert.throws(() => installed.manifest(), { code: "ENOENT" });
  assert.equal(fs.existsSync(key), false);
});

test("damaged common metadata fails closed without affecting a valid node archive", () => {
  const root = temporaryDirectory("rabi-common-publication-corrupt-");
  try {
    const agentRoot = path.join(root, "package"); writeAgent(agentRoot);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const digest = store.publication().releaseDigest, selected = store.importRelease(agentRoot);
    store.assignRelease("selected-node", selected.releaseDigest, digest); store.publishCommonRelease(digest);
    const file = path.join(root, "data/lan-agent-releases/common.json"), original = fs.readFileSync(file, "utf8"), record = JSON.parse(original);
    for (const bad of ["{truncated", "null", JSON.stringify({ ...record, schemaVersion: 2 }),
      JSON.stringify({ ...record, releaseDigest: "f".repeat(64) }), JSON.stringify({ ...record, agentRoot: "relative/package" }),
      JSON.stringify({ ...record, manifest: { ...record.manifest, signature: "invalid" } })]) {
      fs.writeFileSync(file, bad);
      assert.throws(() => store.manifest()); assert.throws(() => store.publishCommonRelease(digest));
      assert.throws(() => store.readAsset("0.9.1", "node", "rabi-agent.mjs"));
      assert.equal(fs.readFileSync(file, "utf8"), bad);
      assert.equal(store.publication("selected-node").releaseDigest, selected.releaseDigest);
      assert.ok(store.readAsset("0.9.1", "node", "rabi-agent.mjs", "selected-node").length);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("missing or modified common assets cannot silently advance to a new package", () => {
  const root = temporaryDirectory("rabi-common-publication-assets-");
  try {
    const oldRoot = path.join(root, "old-package"), nextRoot = path.join(root, "next-package"); writeAgent(oldRoot); writeAgent(nextRoot);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot });
    const digest = store.publication().releaseDigest; store.publishCommonRelease(digest);
    const file = path.join(root, "data/lan-agent-releases/common.json"), before = fs.readFileSync(file);
    const nextStore = new LanAgentReleaseStore({ rootDir: root, agentRoot: nextRoot });
    fs.writeFileSync(path.join(oldRoot, "lib/worker.mjs"), "changed after publication");
    assert.throws(() => nextStore.readAsset("0.9.1", "node", "lib/worker.mjs"), /integrity/);
    assert.throws(() => nextStore.publishCommonRelease(digest), /integrity/);
    assert.deepEqual(fs.readFileSync(file), before);
    fs.unlinkSync(path.join(oldRoot, "lib/worker.mjs"));
    assert.throws(() => nextStore.publishCommonRelease(digest));
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(nextStore.publication().releaseDigest, digest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an atomic common selection failure preserves the prior complete record", t => {
  const root = temporaryDirectory("rabi-common-publication-atomic-");
  try {
    const oldRoot = path.join(root, "old-package"), nextRoot = path.join(root, "next-package"); writeAgent(oldRoot); writeAgent(nextRoot);
    fs.writeFileSync(path.join(nextRoot, "lib/worker.mjs"), "next-package");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot: oldRoot });
    const digest = store.publication().releaseDigest; store.publishCommonRelease(digest);
    const file = path.join(root, "data/lan-agent-releases/common.json"), before = fs.readFileSync(file);
    const rename = fs.renameSync;
    const mocked = t.mock.method(fs, "renameSync", (source: fs.PathLike, destination: fs.PathLike) => {
      if (String(destination) === file) throw Object.assign(new Error("Injected common publication failure"), { code: "EIO" });
      return rename(source, destination);
    });
    try { assert.throws(() => new LanAgentReleaseStore({ rootDir: root, agentRoot: nextRoot }).publishCommonRelease(digest), /Injected/); }
    finally { mocked.mock.restore(); }
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(store.publication().releaseDigest, digest);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".tmp")), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a frozen common selection never creates another signing identity after key loss", () => {
  const root = temporaryDirectory("rabi-common-publication-key-");
  try {
    const agentRoot = path.join(root, "package"); writeAgent(agentRoot);
    const signingKeyPath = path.join(root, "data/key.json");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, signingKeyPath });
    const digest = store.publication().releaseDigest; store.publishCommonRelease(digest); fs.unlinkSync(signingKeyPath);
    assert.throws(() => store.manifest()); assert.throws(() => store.publishCommonRelease(digest));
    assert.equal(fs.existsSync(signingKeyPath), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("LAN Agent release manifest signs the published Node resources", () => {
  const root = temporaryDirectory("rabiroute-lan-agent-release-");
  try {
    const agentRoot = path.join(root, "agent");
    writeAgent(agentRoot);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, signingKeyPath: path.join(root, "data", "signing.json") });
    const manifest = store.manifest();
    assert.equal(manifest.version, "0.9.1");
    const publication = store.publication();
    assert.equal(publication.version, manifest.version);
    assert.match(publication.releaseDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(store.publication(), publication);
    fs.writeFileSync(path.join(agentRoot, "lib", "worker.mjs"), "export const worker = false;\n");
    assert.notEqual(store.publication().releaseDigest, publication.releaseDigest);
    fs.writeFileSync(path.join(agentRoot, "lib", "worker.mjs"), "export const worker = true;\n");
    assert.equal(manifest.platform, "node");
    assert.equal(manifest.minNodeVersion, "22.13.0");
    assert.deepEqual(manifest.files.map(file => file.path), ["desktop/rabi-agent.ico", "lib/worker.mjs", "package.json", "rabi-agent.mjs"]);
    assert.deepEqual(store.readAsset("0.9.1", "node", "desktop/rabi-agent.ico"), fs.readFileSync(path.join(agentRoot, "desktop", "rabi-agent.ico")));
    assert.match(manifest.publicKeySha256, /^[a-f0-9]{64}$/);
    assert.equal(verifyLanAgentReleaseManifest(manifest, manifest.publicKeySha256), true);
    const entry = manifest.files.find(file => file.path === "rabi-agent.mjs");
    assert.ok(entry);
    assert.equal(entry.sha256, createHash("sha256").update("export const version = '0.9.1';\n").digest("hex"));
    assert.equal(store.readAsset("0.9.1", "node", "rabi-agent.mjs").toString("utf8"), "export const version = '0.9.1';\n");
    assert.throws(() => store.readAsset("0.9.0", "node", "rabi-agent.mjs"), /not available/);
    assert.throws(() => store.readAsset("0.9.1", "node", "../secret.mjs"), /Invalid|not available/);

    const replacementStore = new LanAgentReleaseStore({
      rootDir: root,
      agentRoot,
      signingKeyPath: path.join(root, "data", "replacement-signing.json")
    });
    const replacementManifest = replacementStore.manifest();
    assert.notEqual(replacementManifest.publicKeySha256, manifest.publicKeySha256);
    assert.equal(verifyLanAgentReleaseManifest(replacementManifest, manifest.publicKeySha256), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("installed releases read immutable package assets while keeping the signing identity in private data", () => {
  const root = temporaryDirectory("rabi-instance-packaged-release-");
  try {
    const agentRoot = path.join(root, "immutable", "apps", "rabi-agent");
    writeAgent(agentRoot);
    fs.mkdirSync(path.join(agentRoot, "runtime"));
    fs.writeFileSync(path.join(agentRoot, "runtime", "management.mjs"), "export const bundled = true;");
    const privateRoot = path.join(root, "private");
    const store = new LanAgentReleaseStore({ rootDir: privateRoot, agentRoot });
    const manifest = store.manifest();
    assert.ok(manifest.files.some(file => file.path === "runtime/management.mjs"));
    assert.equal(fs.existsSync(path.join(privateRoot, "data", "lan-agent-release-signing-key.json")), true);
    assert.equal(fs.existsSync(path.join(agentRoot, "data")), false);
    assert.equal(verifyLanAgentReleaseManifest(manifest, manifest.publicKeySha256), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("node release selection preserves the common signed bytes, freezes candidates and survives restart", () => {
  const root = temporaryDirectory("rabi-selected-release-");
  try {
    const agentRoot = path.join(root, "common"), candidate = path.join(root, "candidate");
    writeAgent(agentRoot); writeAgent(candidate);
    fs.writeFileSync(path.join(candidate, "lib", "worker.mjs"), "export const isolatedFix = true;\n");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const original = store.publication(), common = store.manifest();
    const selected = store.importRelease(candidate);
    assert.equal(selected.version, original.version); assert.notEqual(selected.releaseDigest, original.releaseDigest);
    assert.deepEqual(store.manifest(), common); assert.deepEqual(store.publication("node-other"), original);
    assert.deepEqual(store.assignRelease("node-selected", selected.releaseDigest, original.releaseDigest), selected);
    const manifest = store.manifest("node-selected");
    assert.equal(verifyLanAgentReleaseManifest(manifest, common.publicKeySha256), true);
    assert.deepEqual(store.publication("node-selected"), selected);
    assert.deepEqual(store.manifest("node-other"), common);
    // Incoming candidate files are no longer authoritative after import.
    fs.writeFileSync(path.join(candidate, "lib", "worker.mjs"), "changed after import");
    assert.equal(store.readAsset(selected.version, "node", "lib/worker.mjs", "node-selected").toString(), "export const isolatedFix = true;\n");
    const restored = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    assert.deepEqual(restored.publication("node-selected"), selected);
    const entry = manifest.files.find(file => file.path === "lib/worker.mjs"); assert.ok(entry);
    const snapshot = new URL(entry.downloadUrl, "http://localhost").searchParams.get("release"); assert.ok(snapshot);
    assert.deepEqual(restored.assignRelease("node-selected", null, selected.releaseDigest), original);
    // An already downloaded signed manifest keeps identifying its original bytes.
    assert.equal(restored.readAsset(selected.version, "node", entry.path, "node-selected", snapshot).toString(), "export const isolatedFix = true;\n");
    assert.deepEqual(restored.manifest("node-selected"), common);
    assert.throws(() => restored.assignRelease("node-selected", selected.releaseDigest, selected.releaseDigest), LanAgentReleaseSelectionConflictError);
    assert.deepEqual(restored.publication("node-selected"), original);
    assert.throws(() => restored.assignRelease("node-selected", "f".repeat(64), original.releaseDigest));
    assert.deepEqual(restored.publication("node-selected"), original);
    assert.throws(() => restored.readAsset(selected.version, "node", "../secret", undefined, snapshot));
    assert.throws(() => restored.readAsset(selected.version, "node", entry.path, undefined, "../../outside"));
    assert.deepEqual(restored.manifest("constructor"), common);
    assert.deepEqual(restored.importRelease(path.join(root, "common")), restored.importRelease(path.join(root, "common")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("archive import and assignment each read one signed manifest and check every archived file", t => {
  const root = temporaryDirectory("rabi-archive-batch-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentRoot = desktopFixture(root, "common", "0.4.1");
  const candidate = desktopFixture(root, "candidate", "0.4.2");
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(candidate, "lib", `part-${i}.mjs`), String(i));
  const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
  const current = store.publication();
  const snapshots = path.join(root, "data/lan-agent-releases/snapshots") + path.sep;
  const reads = t.mock.method(fs, "readFileSync");
  const batchReads = () => {
    const files = reads.mock.calls.map(call => String(call.arguments[0])).filter(file => file.startsWith(snapshots));
    reads.mock.resetCalls();
    return files.sort();
  };
  const selected = store.importRelease(candidate);
  const imported = batchReads();
  store.assignRelease("test-node", selected.releaseDigest, current.releaseDigest);
  const assigned = batchReads();
  reads.mock.restore();

  const manifest = store.manifest("test-node");
  assert.ok(manifest.files.length >= 16);
  const snapshot = new URL(manifest.files[0]!.downloadUrl, "http://localhost").searchParams.get("release");
  assert.ok(snapshot);
  const folder = path.join(snapshots, snapshot);
  const metadata = path.join(folder, "manifest.json");
  const count = (files: string[]) => files.filter(file => file === metadata).length;
  assert.deepEqual({ imported: count(imported), assigned: count(assigned) }, { imported: 1, assigned: 1 });
  const expected = [metadata, ...manifest.files.map(file => path.join(folder, "assets", file.path))].sort();
  assert.deepEqual(imported, expected);
  assert.deepEqual(assigned, expected);
});

function archiveSelectionFixture(root: string) {
  const agentRoot = desktopFixture(root, "common", "0.4.1");
  const candidate = desktopFixture(root, "candidate", "0.4.2");
  const owner = new LanAgentReleaseStore({ rootDir: root, agentRoot });
  const common = owner.publication();
  const worker = "lib/worker.mjs";
  const archive = (node: string, contents: string) => {
    fs.writeFileSync(path.join(candidate, worker), contents);
    const release = owner.importRelease(candidate);
    owner.assignRelease(node, release.releaseDigest, common.releaseDigest);
    const url = owner.manifest(node).files[0]!.downloadUrl;
    const snapshot = new URL(url, "http://localhost").searchParams.get("release")!;
    const directory = path.join(root, "data/lan-agent-releases/snapshots", snapshot);
    return { ...release, snapshot, metadata: path.join(directory, "manifest.json"), asset: path.join(directory, "assets", worker) };
  };
  const first = archive("node-a", "first");
  const second = archive("node-b", "other");
  const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, immutablePackage: true });
  const lock = path.join(root, "data/lan-agent-releases/selection.lock");
  const pointer = () => fs.readFileSync(path.join(root, "data/lan-agent-releases/selections.json"));
  return { store, owner, common, first, second, worker, lock, pointer };
}

test("asynchronous node verification leaves the lock free and a later CAS wins", async t => {
  const root = temporaryDirectory("rabi-release-race-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, owner, common, first, second, lock, pointer } = archiveSelectionFixture(root);
  const reads = t.mock.method(fs.promises, "readFile");
  const pending = store.assignReleaseAsync("node-a", second.releaseDigest, first.releaseDigest, () => {});
  // We are still in this turn, before the first file read can settle.
  assert.ok(reads.mock.callCount() > 0);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(owner.assignRelease("node-a", null, first.releaseDigest), common);
  const winner = pointer();
  await assert.rejects(pending, LanAgentReleaseSelectionConflictError);
  assert.deepEqual(pointer(), winner);
  assert.deepEqual(store.publication("node-a"), common);

  const saved = await store.assignReleaseAsync("node-a", second.releaseDigest, common.releaseDigest, () => {});
  assert.equal(saved.releaseDigest, second.releaseDigest);
  assert.deepEqual(owner.publication("node-a"), saved);
  assert.equal(fs.existsSync(lock), false);
});

test("lost ownership, cancellation and damaged assets cannot commit an asynchronous assignment", async t => {
  const root = temporaryDirectory("rabi-release-guard-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, first, second, lock, pointer } = archiveSelectionFixture(root);
  const original = pointer();
  const assign = (guard: () => void, signal?: AbortSignal) =>
    store.assignReleaseAsync("node-a", second.releaseDigest, first.releaseDigest, guard, signal);
  let active = true;
  const pending = assign(() => { if (!active) throw new Error("retired during verification"); });
  active = false;
  await assert.rejects(pending, /retired during verification/);
  await assert.rejects(assign(() => { if (fs.existsSync(lock)) throw new Error("retired before commit"); }), /retired before commit/);
  const controller = new AbortController();
  const cancelled = assign(() => {}, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  fs.writeFileSync(second.asset, "wrong");
  await assert.rejects(assign(() => {}), /integrity mismatch/);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(pointer(), original);
});

test("an unlock error after the atomic selection write reports the asynchronous assignment as committed", async t => {
  const root = temporaryDirectory("rabi-release-unlock-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, owner, first, second, lock, pointer } = archiveSelectionFixture(root);
  const expected = { ...JSON.parse(pointer().toString()), "node-a": second.releaseDigest };
  const unlink = fs.unlinkSync;
  let observedAtUnlock: unknown;
  const blocked = t.mock.method(fs, "unlinkSync", (file: fs.PathLike) => {
    if (file !== lock) return unlink(file);
    observedAtUnlock = JSON.parse(pointer().toString());
    throw Object.assign(new Error("selection lock busy"), { code: "EBUSY", syscall: "unlink", path: lock });
  });
  try {
    await assert.rejects(store.assignReleaseAsync("node-a", second.releaseDigest, first.releaseDigest, () => {}),
      { selectionCommitted: true });
  } finally { blocked.mock.restore(); }
  assert.deepEqual(observedAtUnlock, expected);
  assert.deepEqual(JSON.parse(pointer().toString()), expected);
  assert.equal(owner.publication("node-a").releaseDigest, second.releaseDigest);
});

test("asynchronous assignment rechecks the digest index after reading the candidate", async t => {
  const root = temporaryDirectory("rabi-release-reindex-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, first, second, pointer } = archiveSelectionFixture(root);
  const original = pointer();
  const pending = store.assignReleaseAsync("node-a", second.releaseDigest, first.releaseDigest, () => {});
  const index = path.join(root, "data/lan-agent-releases/digests", second.releaseDigest + ".json");
  fs.writeFileSync(index, JSON.stringify({ snapshot: first.snapshot }));
  await assert.rejects(pending, /archived release digest mismatch/);
  assert.deepEqual(pointer(), original);
});

test("immutable archive cache follows one signed snapshot and rechecks assets, metadata and signer", t => {
  const root = temporaryDirectory("rabi-archive-cache-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, first, second, worker } = archiveSelectionFixture(root);
  const reads = t.mock.method(fs, "readFileSync");
  const metadataReads = () => reads.mock.calls.filter(call =>
    call.arguments[0] === first.metadata || call.arguments[0] === second.metadata).length;
  const read = (release: typeof first) =>
    store.readAsset(release.version, "node", worker, undefined, release.snapshot).toString();
  assert.equal(read(first), "first");
  const manifest = store.manifest("node-a");
  assert.ok(Object.isFrozen(manifest.files[0]));
  assert.equal(read(first), "first");
  assert.equal(metadataReads(), 1);
  assert.equal(first.version, second.version);
  assert.equal(read(second), "other");
  assert.equal(read(first), "first");
  assert.equal(metadataReads(), 3);
  reads.mock.restore();

  fs.writeFileSync(first.asset, "wrong");
  assert.throws(() => read(first), /integrity mismatch/);
  fs.writeFileSync(first.asset, "first");
  const replace = (file: string, bytes: string) => {
    fs.writeFileSync(file + ".new", bytes);
    fs.renameSync(file + ".new", file);
  };
  replace(first.metadata, JSON.stringify({ ...manifest, signature: "" }));
  assert.throws(() => read(first), /signature mismatch/);
  replace(first.metadata, JSON.stringify(manifest));
  assert.equal(read(first), "first");
  const key = path.join(root, "data/lan-agent-release-signing-key.json");
  const { publicKey } = generateKeyPairSync("ed25519");
  replace(key, JSON.stringify({ publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }));
  assert.throws(() => read(first), /signature mismatch/);
});

test("a malformed release selection isolates its node while healthy nodes can list, read and update", () => {
  const root = temporaryDirectory("rabi-selected-release-local-corruption-");
  try {
    const agentRoot = path.join(root, "common"), candidate = path.join(root, "candidate");
    writeAgent(agentRoot); writeAgent(candidate);
    fs.writeFileSync(path.join(candidate, "lib", "worker.mjs"), "export const isolatedFix = true;\n");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const common = store.manifest(), original = store.publication(), selected = store.importRelease(candidate);
    store.assignRelease("healthy", selected.releaseDigest, original.releaseDigest);
    const selectionFile = path.join(root, "data/lan-agent-releases/selections.json");
    const invalid = { retiredDigest: "corrupt" };
    fs.writeFileSync(selectionFile, JSON.stringify({ healthy: selected.releaseDigest, invalid }));
    assert.deepEqual([...store.nodeReleaseDigests(["healthy", "invalid", "unassigned"], common)], [
      ["healthy", selected.releaseDigest], ["unassigned", original.releaseDigest]
    ]);
    assert.deepEqual(store.publication("healthy"), selected);
    assert.deepEqual(store.publication("unassigned"), original);
    assert.throws(() => store.publication("invalid"), /Invalid node release selection/);
    assert.throws(() => store.assignRelease("invalid", null, original.releaseDigest), /Invalid node release selection/);
    assert.deepEqual(store.assignRelease("healthy", null, selected.releaseDigest), original);
    assert.deepEqual(JSON.parse(fs.readFileSync(selectionFile, "utf8")), { invalid });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("failed release registration or signing leaves node selections and common publication intact", () => {
  const root = temporaryDirectory("rabi-selected-release-failure-");
  try {
    const agentRoot = path.join(root, "common"), candidate = path.join(root, "candidate"); writeAgent(agentRoot); writeAgent(candidate);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const original = store.publication(); const selected = store.importRelease(candidate);
    store.assignRelease("node-selected", selected.releaseDigest, original.releaseDigest);
    const pointer = fs.readFileSync(path.join(root, "data/lan-agent-releases/selections.json"));
    const bad = new LanAgentReleaseStore({ rootDir: root, agentRoot, signingKeyPath: path.join(root, "invalid-key.json") });
    fs.writeFileSync(path.join(root, "invalid-key.json"), JSON.stringify({ publicKey: "invalid", privateKey: "invalid" }));
    assert.throws(() => bad.importRelease(candidate));
    assert.deepEqual(fs.readFileSync(path.join(root, "data/lan-agent-releases/selections.json")), pointer);
    const manifest = store.manifest("node-selected");
    const entry = manifest.files.at(-1)!;
    const snapshot = new URL(entry.downloadUrl, "http://localhost").searchParams.get("release")!;
    const folder = path.join(root, "data/lan-agent-releases/snapshots", snapshot);
    const asset = path.join(folder, "assets", entry.path);
    const bytes = store.readAsset(selected.version, "node", entry.path, undefined, snapshot);
    assert.ok(bytes.length);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    fs.writeFileSync(asset, changed);
    assert.throws(() => store.readAsset(selected.version, "node", entry.path, undefined, snapshot), /integrity/);
    assert.throws(() => store.readAsset(selected.version, "node", entry.path, "node-selected"), /integrity/);
    assert.throws(() => store.assignRelease("node-other", selected.releaseDigest, original.releaseDigest), /integrity/);
    assert.throws(() => store.importRelease(candidate), /integrity/);
    fs.writeFileSync(asset, bytes);
    const signature = Buffer.from(manifest.signature, "base64");
    signature[0] ^= 1;
    fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ ...manifest, signature: signature.toString("base64") }));
    assert.throws(() => store.readAsset(selected.version, "node", entry.path, undefined, snapshot), /signature mismatch/);
    assert.throws(() => store.readAsset(selected.version, "node", entry.path, "node-selected"), /signature mismatch/);
    assert.throws(() => store.assignRelease("node-other", selected.releaseDigest, original.releaseDigest), /signature mismatch/);
    assert.throws(() => store.importRelease(candidate), /signature mismatch/);
    assert.deepEqual(fs.readFileSync(path.join(root, "data/lan-agent-releases/selections.json")), pointer);
    assert.deepEqual(store.publication("node-other"), original);
    assert.equal(fs.readdirSync(path.join(root, "data/lan-agent-releases")).some(name => name.startsWith(".prepare-")), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test("new source releases sign the same projected owner bytes for live, common and immutable assets", () => {
  const root = temporaryDirectory("rabi-plugin-owner-release-");
  try {
    const sourceRoot = path.join(root, "source"), agentRoot = path.join(sourceRoot, "apps/rabi-agent"); writeAgent(agentRoot);
    const source = path.join(sourceRoot, "src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    const ownerBytes = Buffer.from("export function normalizeDshBinding(value) { return value; }\n"); fs.writeFileSync(source, ownerBytes);
    const original = 'import { normalizeDshBinding } from "../../../src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs";\nexport { normalizeDshBinding };\n';
    fs.writeFileSync(path.join(agentRoot, "lib/instance-agents.mjs"), original);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, pluginSourceRoot: sourceRoot }), manifest = store.manifest();
    const artifact = "lib/plugin-owners/io.rabiroute.agent.dsh/dsh.mjs";
    assert.equal(manifest.files.filter(file => file.path === artifact).length, 1);
    assert.equal(verifyLanAgentReleaseManifest(manifest, manifest.publicKeySha256), true);
    assert.equal(JSON.stringify(manifest).includes(sourceRoot), false);
    for (const file of manifest.files) {
      const bytes = store.readAsset(manifest.version, "node", file.path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
      assert.equal(bytes.length, file.size);
    }
    const digest = lanAgentReleaseManifestDigest(manifest); store.publishCommonRelease(digest);
    assert.deepEqual(store.readAsset(manifest.version, "node", artifact), ownerBytes);
    const projected = store.readAsset(manifest.version, "node", "lib/instance-agents.mjs");
    assert.match(projected.toString(), /\.\/plugin-owners\/io\.rabiroute\.agent\.dsh\/dsh\.mjs/);
    const archived = store.importRelease(agentRoot, { pluginSourceRoot: sourceRoot }); store.assignRelease("fixture-owner-node", archived.releaseDigest, digest);
    fs.renameSync(sourceRoot, path.join(root, "source-retired"));
    assert.deepEqual(store.readAsset(manifest.version, "node", artifact, "fixture-owner-node"), ownerBytes);
    assert.deepEqual(store.readAsset(manifest.version, "node", "lib/instance-agents.mjs", "fixture-owner-node"), projected);
    assert.equal(fs.readFileSync(path.join(root, "source-retired/apps/rabi-agent/lib/instance-agents.mjs"), "utf8"), original);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an already signed common release keeps original bytes before explicit source publication", () => {
  const root = temporaryDirectory("rabi-legacy-common-owner-");
  try {
    const sourceRoot = path.join(root, "source"), agentRoot = path.join(sourceRoot, "apps/rabi-agent"); writeAgent(agentRoot);
    const relative = "lib/instance-agents.mjs"; fs.writeFileSync(path.join(agentRoot, relative), "export const original = true;\n");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot, pluginSourceRoot: sourceRoot }), manifest = store.manifest();
    const source = path.join(sourceRoot, "src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs");
    fs.mkdirSync(path.dirname(source), { recursive: true }); fs.writeFileSync(source, "export function normalizeDshBinding(value) { return value; }\n");
    const oldBytes = Buffer.from('import { normalizeDshBinding } from "../../../src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs";\n');
    // This archived format predates owner projection; its signed bytes are the contract.
    fs.writeFileSync(path.join(agentRoot, relative), oldBytes);
    const entry = manifest.files.find(file => file.path === relative)!;
    entry.sha256 = createHash("sha256").update(oldBytes).digest("hex"); entry.size = oldBytes.length;
    const keys = JSON.parse(fs.readFileSync(path.join(root, "data/lan-agent-release-signing-key.json"), "utf8"));
    manifest.signature = sign(null, Buffer.from(JSON.stringify({ version: manifest.version, platform: manifest.platform, minNodeVersion: manifest.minNodeVersion, files: manifest.files })), keys.privateKey).toString("base64");
    assert.equal(verifyLanAgentReleaseManifest(manifest, manifest.publicKeySha256), true);
    const digest = lanAgentReleaseManifestDigest(manifest), common = path.join(root, "data/lan-agent-releases/common.json");
    fs.mkdirSync(path.dirname(common), { recursive: true });
    fs.writeFileSync(common, JSON.stringify({ schemaVersion: 1, releaseDigest: digest, agentRoot: fs.realpathSync(agentRoot), manifest }));
    const before = fs.readFileSync(common);
    assert.deepEqual(store.manifest(), manifest);
    assert.deepEqual(store.readAsset(manifest.version, "node", relative), oldBytes);
    assert.deepEqual(fs.readFileSync(common), before);
    // The integrity check for an explicit update must also read original bytes.
    assert.doesNotThrow(() => store.publishCommonRelease(digest));
    assert.equal(store.manifest().files.some(file => file.path === "lib/plugin-owners/io.rabiroute.agent.dsh/dsh.mjs"), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test("importing a materialized legacy package signs its original bytes without source projection", () => {
  const root = temporaryDirectory("rabi-legacy-materialized-import-");
  try {
    const agentRoot = path.join(root, "materialized"); writeAgent(agentRoot);
    const relative = "lib/instance-agents.mjs", bytes = Buffer.from('import { normalizeDshBinding } from "../../../src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs";\n');
    fs.writeFileSync(path.join(agentRoot, relative), bytes);
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot }), manifest = store.manifest();
    assert.equal(manifest.files.some(file => file.path.includes("plugin-owners")), false);
    assert.deepEqual(store.readAsset(manifest.version, "node", relative), bytes);
    const digest = lanAgentReleaseManifestDigest(manifest), archive = store.importRelease(agentRoot);
    store.assignRelease("legacy-materialized-node", archive.releaseDigest, digest);
    fs.renameSync(agentRoot, path.join(root, "materialized-retired"));
    assert.deepEqual(store.readAsset(manifest.version, "node", relative, "legacy-materialized-node"), bytes);
    assert.equal(store.manifest("legacy-materialized-node").files.some(file => file.path.includes("plugin-owners")), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("immutable Host release metadata reuses the signed package snapshot without rereading assets, while source mode detects changed bytes", t => {
 const root=temporaryDirectory("rabi-immutable-release-");t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const agentRoot=path.join(root,"agent");writeAgent(agentRoot);const immutable=new LanAgentReleaseStore({rootDir:root,agentRoot,immutablePackage:true});const first=immutable.manifest();
 const read=fs.readFileSync;let assetReads=0;t.mock.method(fs,"readFileSync",((...args:Parameters<typeof fs.readFileSync>)=>{if(String(args[0]).startsWith(agentRoot+path.sep))assetReads++;return (read as (...args:Parameters<typeof fs.readFileSync>)=>ReturnType<typeof fs.readFileSync>)(...args);}) as typeof fs.readFileSync);
 for(let i=0;i<50;i++)assert.equal(immutable.manifest(),first);assert.equal(assetReads,0);
 assert.equal(Object.isFrozen(first.files),true);assert.equal(Object.isFrozen(first.files[0]),true);
 fs.writeFileSync(path.join(agentRoot,"lib/worker.mjs"),"export const changed = true;\n");
 assert.equal(immutable.manifest(),first,"illegal in-place edits do not silently become another signed package");
 assert.throws(()=>immutable.readAsset(first.version,"node","lib/worker.mjs"),/integrity mismatch/);
 const source=new LanAgentReleaseStore({rootDir:root,agentRoot});const changed=source.manifest();assert.notEqual(lanAgentReleaseManifestDigest(changed),lanAgentReleaseManifestDigest(first));
});

test("a signer change during immutable manifest creation cannot label an old signature with a new key stamp",t=>{
 const root=temporaryDirectory("rabi-release-signer-race-");t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const agentRoot=path.join(root,"agent");writeAgent(agentRoot);
 const signingKeyPath=path.join(root,"signer.json");const initial=new LanAgentReleaseStore({rootDir:root,agentRoot,signingKeyPath}).manifest();
 const pair=generateKeyPairSync("ed25519");const nextKeys={publicKey:pair.publicKey.export({type:"spki",format:"pem"}).toString(),privateKey:pair.privateKey.export({type:"pkcs8",format:"pem"}).toString()};
 const stat=fs.statSync;let reads=0;t.mock.method(fs,"statSync",((file:fs.PathLike,...args:unknown[])=>{
  if(String(file)===signingKeyPath && ++reads===2)fs.writeFileSync(signingKeyPath,JSON.stringify(nextKeys));
  return (stat as (...args:unknown[])=>unknown)(file,...args);
 }) as typeof fs.statSync);
 const owner=new LanAgentReleaseStore({rootDir:root,agentRoot,signingKeyPath,immutablePackage:true});const raced=owner.manifest();assert.equal(raced.publicKeySha256,initial.publicKeySha256);
 const fresh=owner.manifest();assert.equal(fresh.publicKey,nextKeys.publicKey.trim());assert.notEqual(fresh,raced);assert.equal(verifyLanAgentReleaseManifest(fresh,fresh.publicKeySha256),true);
 assert.equal(owner.manifest(),fresh);
});


test("desktop resource resolution verifies imported worker bytes without changing release selections", () => {
  const root = temporaryDirectory("rabi-desktop-resource-release-");
  try {
    const agentRoot = path.join(root, "agent"); writeAgent(agentRoot);
    fs.mkdirSync(path.join(agentRoot, "dist/native"), { recursive: true });
    fs.writeFileSync(path.join(agentRoot, "dist/native/RabiAgent.Computer.exe"), "synthetic worker bytes");
    const store = new LanAgentReleaseStore({ rootDir: root, agentRoot });
    const imported = store.importRelease(agentRoot);
    const before = store.publication();
    const resolved = store.desktopResourceRelease(imported.releaseDigest);
    assert.equal(resolved.version, imported.version);
    assert.equal(resolved.digest, imported.releaseDigest);
    assert.equal(fs.readFileSync(resolved.nativeOptions.executable, "utf8"), "synthetic worker bytes");
    assert.deepEqual(store.publication(), before);
    assert.equal(store.selectedReleaseDigest("synthetic-node"), undefined);
    fs.writeFileSync(resolved.nativeOptions.executable, "corrupt synthetic worker");
    assert.throws(() => store.desktopResourceRelease(imported.releaseDigest), /integrity mismatch/);
    const signingKey = path.join(root, "data/lan-agent-release-signing-key.json");
    fs.unlinkSync(signingKey);
    assert.throws(() => store.desktopResourceRelease(imported.releaseDigest), /ENOENT/);
    assert.equal(fs.existsSync(signingKey), false, "read-only resolution never creates a replacement signing identity");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
