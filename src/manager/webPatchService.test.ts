import assert from "node:assert/strict";
import fs from "node:fs/promises";
import nativeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { buildWebPatch, verifyWebPatch, webPatchBackend, webPatchHash, webPatchPath, writeWebPatchJson } from "./webPatchCatalog.js";
import { WebPatchService, type WebPatchIdentity } from "./webPatchService.js";
import { WebPatchWatcher } from "./webPatchWatcher.js";
import { NativeWebguiStaticOwner } from "./nativeWebguiStaticOwner.js";
import { createWebguiStaticOperations } from "./webguiStaticOperations.js";
import { createCorePublicOperations, type CorePublicOperationsContext } from "./corePublicOperations.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { handleWebPatchApi } from "./webPatchRoutes.js";
import { pluginCatalogFixture } from "./pluginCatalogOperations.fixture.js";
import { PluginPackageCatalog, GenerationRuntime, loadPluginProfile } from "../plugin-kernel/index.js";
import { WebPluginModuleRegistry } from "./webPluginModules.js";
import { createPluginCatalogOperations } from "./pluginCatalogOperations.js";

const identity: WebPatchIdentity = { applicationGenerationId: "application", managerInstanceId: "manager", pluginGenerationId: "plugins" };

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("stopping initial Web preparation joins the current file operation and removes its staging directory", async context => {
  const sample = await fixture(context), entered = gate(), release = gate();
  const stoppedState = path.join(sample.root, "stop-during-initialization");
  const originalCopy = fs.copyFile.bind(fs);
  const copy = context.mock.method(fs, "copyFile", async (source: Parameters<typeof fs.copyFile>[0], destination: Parameters<typeof fs.copyFile>[1]) => {
    await originalCopy(source, destination);
    if (String(destination).startsWith(stoppedState)) { entered.resolve(); await release.promise; }
  });
  const service = new WebPatchService({ packageRoot: sample.packageRoot, stateRoot: stoppedState, identity: () => identity,
    serialize: async (_generation, action) => action() });
  let stopping: Promise<void> | undefined;
  try {
    await Promise.race([entered.promise, service.ready.then(() => assert.fail("Initial preparation settled before the controlled file operation."))]);
    let complete = false; stopping = service.stop().then(() => { complete = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(complete, false);
    release.resolve(); await stopping;
    assert.equal(service.status().error, undefined);
    assert.deepEqual(await fs.readdir(service.candidates), []);
    await assert.rejects(fs.stat(path.join(stoppedState, "states")), { code: "ENOENT" });
  } finally {
    release.resolve(); await Promise.allSettled([stopping, service.stop()]); copy.mock.restore();
  }
});

test("cancelling backend hashing closes the real file stream before its owner settles", async context => {
  const sample = await fixture(context), abort = new AbortController();
  await sample.write("dist/slow-backend.js", "x".repeat(1024 * 1024));
  const originalStream = nativeFs.createReadStream; let opened: nativeFs.ReadStream | undefined; let closed = false;
  const mock = context.mock.method(nativeFs, "createReadStream", ((filename: nativeFs.PathLike, options?: Parameters<typeof nativeFs.createReadStream>[1]) => {
    const stream = originalStream(filename, options);
    if (String(filename).endsWith("slow-backend.js")) {
      opened = stream; stream.once("close", () => { closed = true; });
      stream.once("data", () => abort.abort(new Error("Fixture owner stopped")));
    }
    return stream;
  }) as typeof nativeFs.createReadStream);
  syncBuiltinESMExports();
  try { await assert.rejects(webPatchBackend(sample.packageRoot, abort.signal), /abort|Fixture owner stopped/i); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(opened); assert.equal(closed, true); assert.equal(opened.destroyed, true); assert.equal(Reflect.get(opened, "fd"), null);
  assert.equal((await fs.stat(path.join(sample.packageRoot, "dist/slow-backend.js"))).size, 1024 * 1024);
});

test("stop joins an accepted candidate import without cancelling its verified bytes", async context => {
  const sample = await fixture(context), next = await sample.candidate(), entered = gate(), release = gate();
  const originalCopy = fs.copyFile.bind(fs);
  const mock = context.mock.method(fs, "copyFile", async (source: Parameters<typeof fs.copyFile>[0], destination: Parameters<typeof fs.copyFile>[1]) => {
    await originalCopy(source, destination);
    if (String(destination).includes(path.sep + ".import-")) { entered.resolve(); await release.promise; }
  });
  const importing = sample.service.importCandidate(next.source, next.revision);
  let stopping: Promise<void> | undefined;
  try {
    await Promise.race([entered.promise, importing.then(() => assert.fail("Candidate import settled before the controlled file operation."))]);
    let complete = false; stopping = sample.service.stop().then(() => { complete = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(complete, false);
    release.resolve(); await importing; await stopping;
    await verifyWebPatch(path.join(sample.service.candidates, next.revision), next.revision);
    assert.equal((await fs.readdir(sample.service.candidates)).some(name => name.startsWith(".import-")), false);
  } finally {
    release.resolve(); await Promise.allSettled([importing, stopping, sample.service.stop()]); mock.mock.restore();
  }
});

test("stop joins an accepted publication through its durable commit and preserves its receipt", async context => {
  const sample = await fixture(context), next = await sample.candidate(), entered = gate(), release = gate();
  await sample.service.importCandidate(next.source, next.revision);
  const originalRename = fs.rename.bind(fs);
  const mock = context.mock.method(fs, "rename", async (source: Parameters<typeof fs.rename>[0], destination: Parameters<typeof fs.rename>[1]) => {
    if (String(destination).endsWith(`${sample.service.status().backend}.json`)) { entered.resolve(); await release.promise; }
    await originalRename(source, destination);
  });
  const publishing = sample.service.publish({ ...identity, operationId: "shutdown-commit", candidate: next.revision, expectedRevision: 0 });
  let stopping: Promise<void> | undefined;
  try {
    await Promise.race([entered.promise, publishing.then(() => assert.fail("Publication settled before the controlled durable commit."))]);
    let complete = false; stopping = sample.service.stop().then(() => { complete = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(complete, false);
    release.resolve(); assert.equal((await publishing).state, "committed"); await stopping;
    const restarted = sample.start(); await restarted.ready;
    assert.equal(restarted.operation("shutdown-commit")?.active, next.revision);
  } finally {
    release.resolve(); await Promise.allSettled([publishing, stopping, sample.service.stop()]); mock.mock.restore();
  }
});

test("watcher stop cancels its uncommitted observation and joins asynchronous cleanup", async context => {
  const sample = await fixture(context), entered = gate(), release = gate(); let abortObserved = false;
  const errors: unknown[] = [];
  const automatic = context.mock.method(sample.service, "automatic", async (_root: string, signal?: AbortSignal) => {
    entered.resolve(); await new Promise<void>(resolve => signal!.addEventListener("abort", () => { abortObserved = true; resolve(); }, { once: true }));
    await release.promise;
  });
  const watcher = new WebPatchWatcher(sample.packageRoot, sample.service, error => errors.push(error));
  let stopping: Promise<void> | undefined;
  try {
    await entered.promise; let complete = false; stopping = watcher.stop().then(() => { complete = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(abortObserved, true); assert.equal(complete, false);
    release.resolve(); await stopping; assert.deepEqual(errors, []);
  } finally {
    release.resolve(); await Promise.allSettled([stopping, watcher.stop()]); automatic.mock.restore();
  }
});

test("native static manifest access checks compatibility and cannot mutate cached authority", async context => {
  const sample = await fixture(context), revision = sample.service.status().active!;
  const manifest = await sample.service.staticManifest(revision);
  assert.equal(manifest.backend, sample.service.status().backend);
  const original = manifest.files[0]!.sha256; manifest.files[0]!.sha256 = "changed-local-copy";
  assert.equal((await sample.service.staticManifest(revision)).files[0]!.sha256, original);
  await assert.rejects(sample.service.staticManifest("invalid-revision"));
  await sample.service.stop(); await assert.rejects(sample.service.staticManifest(revision), /unavailable/);
});

async function fixture(context: { after(action: () => Promise<void>): void }) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "web-patch-test-")));
  const packageRoot = path.join(root, "package");
  const stateRoot = path.join(root, "state");
  const services: WebPatchService[] = [];
  const httpCleanups: Array<() => Promise<void>> = [];
  context.after(async () => {
    await Promise.all(httpCleanups.map(close => close()));
    await Promise.all(services.map(service => service.stop()));
    await fs.rm(root, { recursive: true, force: true });
  });
  async function write(relative: string, body: string) {
    const filename = path.join(packageRoot, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, body);
  }
  await write("dist/manager.js", "export const version = 1;");
  await write("dist/plugins/packages/example/rabi.plugin.json", JSON.stringify({ id: "example", version: "1", entries: { web: { module: "web/client.mjs" } } }));
  await write("dist/plugins/packages/example/web/client.mjs", 'export { activate } from "/assets/module.js";\n');
  await write("ribiwebgui/dist/index.html", '<html><head><link href="./assets/style.css"></head><body><script type="module" src="./assets/main.js"></script></body></html>');
  await write("ribiwebgui/dist/assets/main.js", 'import "./lazy.js";');
  await write("ribiwebgui/dist/assets/lazy.js", 'export const value = "old";');
  await write("ribiwebgui/dist/assets/module.js", "export function activate() { return 1; }");
  await write("ribiwebgui/dist/assets/style.css", "body { color: red; }");
  await write("assets/icon.svg", "<svg/>");
  await write("docs/guide.md", "old guide");
  function start() {
    const service = new WebPatchService({ packageRoot, stateRoot, identity: () => identity,
      serialize: async (generation, action) => { assert.equal(generation, identity.pluginGenerationId); return action(); } });
    services.push(service);
    return service;
  }
  const service = start();
  await service.ready;
  assert.equal(service.status().state, "ready", service.status().error);
  async function candidate(value = "new") {
    await write("ribiwebgui/dist/assets/lazy.js", `export const value = ${JSON.stringify(value)};`);
    await write("docs/guide.md", `${value} guide`);
    const output = path.join(packageRoot, "dist/web-patches");
    const revision = await buildWebPatch(packageRoot, output);
    return { output, revision, source: path.join(output, revision) };
  }
  let serving: Promise<{ base: string }> | undefined;
  function serve(owningService = service) {
    return serving ??= (async () => {
      const owner = new NativeWebguiStaticOwner({ packageRoot, webuiDistPath: path.join(packageRoot, "ribiwebgui/dist"), patches: owningService,
        isControlPath: value => value.startsWith("/api/") || value === "/health" || value.startsWith("/_rabiroute/host/") });
      const registry = new ManagerPluginRouteRegistry(), definitions = createWebguiStaticOperations(owner);
      const staticRegistration = registry.registerHttpProxies("web-publication-static-fixture", [...definitions.resources, definitions.fallback]);
      const publicRegistration = registry.registerOperations("web-publication-core-fixture", createCorePublicOperations({ identity: () => identity, webPatches: owningService } as unknown as CorePublicOperationsContext)
        .filter(value => value.contract.pathTemplate.startsWith("/api/web-patches")));
      const server = http.createServer((request, response) => {
        const url = new URL(request.url!, "http://fixture");
        if (url.pathname === "/health") { response.end("healthy"); return; }
        if (handleWebPatchApi(request, url, response, { service: owningService, identity: null, readJson: async () => ({}), json: (target, status, body) => { target.writeHead(status, { "content-type": "application/json" }); target.end(JSON.stringify(body)); } })) return;
        if (!registry.handle(request, url, response)) response.writeHead(404).end();
      });
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      httpCleanups.push(async () => { server.closeAllConnections(); await Promise.all([staticRegistration.dispose(), publicRegistration.dispose()]); await new Promise<void>(resolve => server.close(() => resolve())); assert.equal(owner.activeFileCount(), 0); });
      return { base: `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}` };
    })();
  }
  async function readShell() {
    const { base } = await serve(), response = await fetch(base + "/"), body = await response.text();
    assert.equal(response.status, 200, body);
    const revision = body.match(/data-rabi-web-release="([a-f0-9]{64})"/)?.[1]; assert.ok(revision);
    return { revision, body };
  }
  async function readAsset(revision: string, filename: string) {
    const { base } = await serve(), response = await fetch(`${base}/_rabiroute/web/${revision}/${filename}`);
    const body = await response.text(); assert.equal(response.status, 200, body); return { body };
  }
  return { root, packageRoot, stateRoot, service, start, write, candidate, serve, readShell, readAsset };

}

test("atomic release keeps old HTML, lazy assets, documentation and module entry pinned; rollback and restart preserve receipts", async context => {
  const sample = await fixture(context);
  const original = (await sample.readShell())!;
  const next = await sample.candidate();
  await sample.service.importCandidate(next.source, next.revision);
  const request = { ...identity, operationId: "publish", candidate: next.revision, expectedRevision: 0 };
  const receipt = await sample.service.publish(request);
  assert.equal(receipt.revision, 1);
  assert.deepEqual(await sample.service.publish(request), receipt);
  assert.match((await sample.readShell())!.body, new RegExp(`/_rabiroute/web/${next.revision}/web/assets/main.js`));
  assert.match(original.body, new RegExp(`data-rabi-web-release="${original.revision}"`));
  assert.match((await sample.readAsset(original.revision, "web/assets/lazy.js")).body.toString(), /old/);
  assert.equal((await sample.readAsset(original.revision, "docs/guide.md")).body.toString(), "old guide");
  assert.equal((await sample.readAsset(next.revision, "docs/guide.md")).body.toString(), "new guide");
  const modules = [{ id: "web-example", pluginId: "example", version: "1", rev: "legacy", entryPath: "web/client.mjs", instances: [] }];
  assert.equal((await sample.service.modules(modules, original.revision))[0]!.rev, original.revision);
  assert.match((await sample.service.module(modules, "web-example", original.revision, "web/client.mjs"))!.source.toString(), new RegExp(original.revision));
  const selfContained = { ...modules[0]!, resourceMode: "package" as const };
  assert.equal((await sample.service.modules([selfContained], original.revision))[0], selfContained);
  assert.equal(await sample.service.module([selfContained], selfContained.id, original.revision, "web/client.mjs"), undefined);
  await assert.rejects(sample.service.publish({ ...request, candidate: original.revision }), /conflict/);
  await assert.rejects(sample.service.publish({ ...request, operationId: "stale" }), /baseline/);
  await assert.rejects(sample.service.publish({ ...request, operationId: "identity", managerInstanceId: "old" }), /identity/);
  await sample.service.publish({ ...identity, operationId: "rollback", candidate: original.revision, expectedRevision: 1 });
  assert.equal((await sample.readShell())!.revision, original.revision);
  await sample.service.stop();
  const restored = sample.start();
  await restored.ready;
  assert.equal(restored.status().state, "ready", restored.status().error);
  assert.equal(restored.status().active, original.revision);
  assert.deepEqual(restored.operation("publish"), receipt);
});

test("Web release records a declared but missing plugin entry without hiding healthy resources", async context => {
  const sample = await fixture(context);
  await fs.unlink(path.join(sample.packageRoot, "dist/plugins/packages/example/web/client.mjs"));
  const candidate = await sample.candidate();
  const manifest = await verifyWebPatch(candidate.source, candidate.revision);
  assert.ok(manifest.moduleDiagnostics?.some(item => item.pluginId === "example" && item.code === "PLUGIN_WEB_RESOURCE_INVALID" && /ENOENT/.test(item.message)));
  assert.equal(manifest.modules.some(item => item.pluginId === "example"), false);
  assert.ok(manifest.files.some(item => item.path === "web/index.html"));
});

test("code and Web share one durable publication and recover together", async context => {
  const sample = await fixture(context);
  const service = sample.start();
  const codeRevision = webPatchHash("fixture code candidate");
  let activeCode = "baseline";
  let commits = 0;
  service.registerCodePublication(async revision => {
    assert.equal(revision, codeRevision);
    return () => { activeCode = revision; commits++; };
  });
  await service.ready;
  const next = await sample.candidate();
  await service.importCandidate(next.source, next.revision);
  const request = { ...identity, operationId: "joint-publication", candidate: next.revision, expectedRevision: 0 };
  const receipt = await service.publish(request, codeRevision);
  assert.equal(activeCode, codeRevision);
  assert.equal(service.status().active, next.revision);
  assert.equal(service.status().codeRevision, codeRevision);
  assert.deepEqual(await service.publish(request, codeRevision), receipt);
  assert.equal(commits, 1);
  await assert.rejects(service.publish(request, webPatchHash("other code")), /conflict/);
  await service.stop();
  activeCode = "baseline";
  const restored = sample.start();
  restored.registerCodePublication(async revision => () => { activeCode = revision; });
  await restored.ready;
  assert.equal(restored.status().state, "ready", restored.status().error);
  assert.equal(restored.status().active, next.revision);
  assert.equal(activeCode, codeRevision);
  assert.equal(restored.operation(request.operationId)?.codeRevision, codeRevision);
});

test("code preparation failure keeps both published versions unchanged", async context => {
  const sample = await fixture(context);
  const service = sample.start();
  service.registerCodePublication(async () => { throw new Error("incompatible code fixture"); });
  await service.ready;
  const original = service.status().active;
  const next = await sample.candidate();
  await service.importCandidate(next.source, next.revision);
  await assert.rejects(service.publish({ ...identity, operationId: "bad-code", candidate: next.revision, expectedRevision: 0 }, webPatchHash("bad")), /incompatible code fixture/);
  assert.equal(service.status().active, original);
  assert.equal(service.status().revision, 0);
  assert.equal(service.operation("bad-code"), undefined);
});

test("a persisted code revision without its owner fails closed on restart", async context => {
  const sample = await fixture(context);
  const service = sample.start();
  service.registerCodePublication(async () => () => {});
  await service.ready;
  await service.publish({ ...identity, operationId: "code-only", candidate: service.status().active!, expectedRevision: 0 }, webPatchHash("code"));
  await service.stop();
  const missingOwner = sample.start();
  await missingOwner.ready;
  assert.equal(missingOwner.status().state, "blocked");
  assert.match(missingOwner.status().error!, /owner is unavailable/);
});

test("a backend-only plugin does not require a Web entry in the complete baseline", async context => {
  const sample = await fixture(context);
  await sample.write("dist/plugins/packages/optional/rabi.plugin.json", JSON.stringify({ id: "optional", version: "1", entries: { manager: { module: "manager.mjs" } } }));
  const baseline = await buildWebPatch(sample.packageRoot, path.join(sample.packageRoot, "candidate")).catch(error => { throw error; });
  const manifest = await verifyWebPatch(path.join(sample.packageRoot, "candidate", baseline), baseline);
  assert.equal(manifest.modules.some(module => module.pluginId === "optional"), false);
});

test("backend mismatch, corrupt candidate and missing entry fail without changing the live release", async context => {
  const sample = await fixture(context);
  const baseline = sample.service.status().active;
  const next = await sample.candidate();
  await fs.writeFile(path.join(next.source, "web/assets/lazy.js"), "tampered");
  await assert.rejects(sample.service.importCandidate(next.source, next.revision), /verification/);
  await sample.write("dist/manager.js", "export const version = 2;");
  const changed = await sample.candidate("incompatible");
  await assert.rejects(sample.service.importCandidate(changed.source, changed.revision), /incompatible/);
  await sample.write("ribiwebgui/dist/index.html", '<html><script src="./assets/absent.js"></script></html>');
  await assert.rejects(sample.candidate(), /missing asset/);
  assert.equal(sample.service.status().active, baseline);
  assert.equal(sample.service.status().revision, 0);
});

test("automatic marker consumes each operation once and does not undo a deliberate rollback", async context => {
  const sample = await fixture(context);
  const baseline = sample.service.status().active!;
  const next = await sample.candidate();
  await writeWebPatchJson(path.join(next.output, "latest.json"), { revision: next.revision, operationId: "automatic" });
  await sample.service.automatic(sample.packageRoot);
  assert.equal(sample.service.status().active, next.revision);
  await sample.service.publish({ ...identity, operationId: "rollback", candidate: baseline, expectedRevision: 1 });
  await sample.service.automatic(sample.packageRoot);
  assert.equal(sample.service.status().active, baseline);
  assert.equal(sample.service.status().revision, 2);
});

test("watcher picks up completed markers after output directory creation and rebuild", async context => {
  const sample = await fixture(context);
  const errors: unknown[] = [];
  const watcher = new WebPatchWatcher(sample.packageRoot, sample.service, error => errors.push(error));
  context.after(async () => watcher.stop());
  async function waitFor(revision: string) {
    const deadline = Date.now() + 10000;
    while (sample.service.status().active !== revision && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(sample.service.status().active, revision, String(errors));
  }
  const first = await sample.candidate();
  await writeWebPatchJson(path.join(first.output, "latest.json"), { revision: first.revision, operationId: "first" });
  await waitFor(first.revision);
  await fs.rm(first.output, { recursive: true, force: true });
  const second = await sample.candidate("second");
  await writeWebPatchJson(path.join(second.output, "latest.json"), { revision: second.revision, operationId: "second" });
  await waitFor(second.revision);
  assert.equal(sample.service.status().revision, 2);
});

test("persisted receipt corruption blocks updates instead of losing idempotency history", async context => {
  const sample = await fixture(context);
  const next = await sample.candidate();
  await sample.service.importCandidate(next.source, next.revision);
  await sample.service.publish({ ...identity, operationId: "original", candidate: next.revision, expectedRevision: 0 });
  const statePath = path.join(sample.stateRoot, "states", `${sample.service.status().backend}.json`);
  const state = JSON.parse(await fs.readFile(statePath, "utf8"));
  state.operations[0].fingerprint = "forged";
  await fs.writeFile(statePath, JSON.stringify(state));
  await sample.service.stop();
  const restored = sample.start();
  await restored.ready;
  assert.equal(restored.status().state, "blocked");
  await assert.rejects(restored.publish({ ...identity, operationId: "new", candidate: next.revision, expectedRevision: 1 }), /unavailable/);
});

test("candidate paths reject traversal and manifest aliases", async context => {
  const sample = await fixture(context);
  for (const filename of ["web/../secret", "web//secret", "web/./secret", "docs/../../secret", "web\\secret", "/web/index.html"]) {
    assert.throws(() => webPatchPath(filename), /Invalid/);
  }
  const next = await sample.candidate();
  await assert.rejects(verifyWebPatch(next.source, "0".repeat(64)), /hash mismatch/);
  const manifest = JSON.parse(await fs.readFile(path.join(next.source, "manifest.json"), "utf8"));
  manifest.files.push({ ...manifest.files[0] });
  const raw = JSON.stringify(manifest);
  await fs.writeFile(path.join(next.source, "manifest.json"), raw);
  await assert.rejects(verifyWebPatch(next.source, webPatchHash(raw)), /file record/);
});

test("Web reconciliation reads confirmed receipts while another write is pending", async context => {
  const sample = await fixture(context), opened = gate(), release = gate();
  const candidate = sample.service.status().active!;
  const first = await sample.service.publish({ ...identity, operationId: "earlier", candidate, expectedRevision: 0 });
  const rename = fs.rename.bind(fs);
  const held = context.mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
    if (String(to).endsWith(`${sample.service.status().backend}.json`)) { opened.resolve(); await release.promise; }
    await rename(from, to);
  });
  const publish = sample.service.publish({ ...identity, operationId: "in-flight", candidate, expectedRevision: 1 });
  try {
    await Promise.race([opened.promise, publish.then(() => assert.fail("Write did not pause."))]);
    const probe = Promise.all([sample.service.reconcile("earlier"), sample.service.reconcile("in-flight")]);
    const result = await Promise.race([probe, new Promise(resolve => setImmediate(() => resolve("blocked")))]);
    assert.deepEqual(result, [{ state: "committed", receipt: first }, { state: "unknown" }]);
    assert.equal(sample.service.status().revision, 1);
    assert.equal(sample.service.status().queued, 1);
    release.resolve();
    const committed = await publish;
    assert.equal(committed.revision, 2);
    assert.deepEqual(await sample.service.reconcile("in-flight"), { state: "committed", receipt: committed });
    assert.deepEqual(await sample.service.reconcile("absent"), { state: "not_started" });
  } finally {
    release.resolve(); await Promise.allSettled([publish]); held.mock.restore();
  }
});

test("Web reconciliation never reports not_started while restoring durable receipts", async context => {
  const sample = await fixture(context), candidate = sample.service.status().active!;
  const committed = await sample.service.publish({ ...identity, operationId: "saved", candidate, expectedRevision: 0 });
  await sample.service.stop();
  const restored = sample.start();
  assert.deepEqual(await restored.reconcile("saved"), { state: "unknown" });
  await restored.ready;
  assert.deepEqual(await restored.reconcile("saved"), { state: "committed", receipt: committed });
});

test("Web state rename releases publication without unlinking a consumed temporary name", async context => {
  const sample = await fixture(context);
  const file = path.join(sample.stateRoot, "states", "isolated.json");
  const unlink = fs.unlink.bind(fs), removals: string[] = [];
  const cleanup = context.mock.method(fs, "unlink", async (target: Parameters<typeof fs.unlink>[0]) => {
    if (String(target).startsWith(file + ".")) removals.push(String(target));
    await unlink(target);
  });
  try {
    await writeWebPatchJson(file, { revision: 1 });
    assert.equal(removals.length, 0);
    const fail = context.mock.method(fs, "rename", async () => { throw new Error("rename refused"); });
    try { await assert.rejects(writeWebPatchJson(file, { revision: 2 }), /rename refused/); }
    finally { fail.mock.restore(); }
    assert.equal(removals.length, 1);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { revision: 1 });
    assert.deepEqual([...(await fs.readdir(path.dirname(file)))], ["isolated.json"]);
  } finally { cleanup.mock.restore(); }
});

test("publication persistence failure is reconciled without replay and receipt reads cannot mutate history", async context => {
  const sample = await fixture(context);
  const next = await sample.candidate();
  await sample.service.importCandidate(next.source, next.revision);
  const originalRename = fs.rename.bind(fs);
  const rename = context.mock.method(fs, "rename", async (source: Parameters<typeof fs.rename>[0], destination: Parameters<typeof fs.rename>[1]) => {
    if (String(destination).endsWith(`${sample.service.status().backend}.json`)) throw new Error("injected persistence failure");
    return originalRename(source, destination);
  });
  const request = { ...identity, operationId: "original", candidate: next.revision, expectedRevision: 0 };
  await assert.rejects(sample.service.publish(request), /persistence/);
  assert.equal(sample.service.status().state, "blocked");
  assert.equal((await sample.service.reconcile("original")).state, "not_started");
  rename.mock.restore();
  assert.equal(sample.service.status().state, "ready");
  const receipt = await sample.service.publish(request);
  receipt.active = "mutated";
  sample.service.operation("original")!.active = "mutated";
  assert.equal(sample.service.operation("original")!.active, next.revision);
  assert.equal((await sample.service.reconcile("original")).state, "committed");
  assert.equal(sample.service.status().revision, 1);
});

test("rename committed before an error still returns the one persisted outcome", async context => {
  const sample = await fixture(context);
  const next = await sample.candidate();
  await sample.service.importCandidate(next.source, next.revision);
  const originalRename = fs.rename.bind(fs);
  const rename = context.mock.method(fs, "rename", async (source: Parameters<typeof fs.rename>[0], destination: Parameters<typeof fs.rename>[1]) => {
    await originalRename(source, destination);
    if (String(destination).endsWith(`${sample.service.status().backend}.json`)) throw new Error("injected lost acknowledgement");
  });
  const request = { ...identity, operationId: "committed", candidate: next.revision, expectedRevision: 0 };
  assert.equal((await sample.service.publish(request)).state, "committed");
  rename.mock.restore();
  assert.equal((await sample.service.publish(request)).revision, 1);
  assert.equal(sample.service.status().revision, 1);
});

test("a Web release maps matching modules while independent native modules retain their descriptors and reads", async context => {
  const sample = await fixture(context), revision = sample.service.status().active!;
  const matched = { id: "web-example", pluginId: "example", version: "1", rev: "native-example-revision", entryPath: "web/client.mjs", instances: [] };
  const app = await pluginCatalogFixture(context, { configure(owner) {
    const native = owner.webModules!;
    owner.webModules = {
      list: async (release, invocation) => sample.service.modules([matched, ...await native.list(undefined, invocation)], release),
      read: async (id, rev, file, invocation) => await sample.service.module([matched, ...await native.list(undefined, invocation)], id, rev, file)
        ?? await native.read(id, rev, file, invocation)
    };
  } });
  const response = await app.fetch(`/api/plugins/modules?webRelease=${revision}`);
  assert.equal(response.status, 200);
  const listed = (await response.json()).data.modules;
  const native = app.modules.list()[0]!;
  assert.equal(listed.length, 2);
  assert.deepEqual(listed[0], { ...matched, rev: revision, entryPath: "web/client.mjs" });
  assert.deepEqual(listed[1], native);
  const input = [matched, native];
  const mapped = await sample.service.modules(input, revision);
  assert.equal(mapped[1], native);
  assert.equal(matched.rev, "native-example-revision");
  assert.deepEqual(await sample.service.modules(input), input);

  const pinned = await app.fetch(`/api/plugins/modules/${matched.id}/${revision}/web/client.mjs`);
  assert.equal(pinned.status, 200);
  assert.match(await pinned.text(), new RegExp(`/_rabiroute/web/${revision}/web/assets/module.js`));
  const prefix = `/api/plugins/modules/${native.id}/${native.rev}/`;
  const original = await app.fetch(prefix + native.entryPath);
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), app.source);
  assert.equal((await app.fetch(prefix + "web/missing.mjs")).status, 404);
  assert.equal((await app.fetch(`/api/plugins/modules/${native.id}/invalid-revision/${native.entryPath}`)).status, 404);
  assert.equal((await app.fetch(`/api/plugins/modules/${native.id}/${"b".repeat(64)}/${native.entryPath}`)).status, 404);
  assert.equal(await sample.service.module(input, matched.id, "invalid-revision", "web/client.mjs"), undefined);
  await assert.rejects(sample.service.modules(input, "invalid-revision"));
});

test("continuous HTTP reads remain available during publication; old assets and HEAD stay valid", async context => {
  const sample = await fixture(context);
  const baseline = sample.service.status().active!;
  const { base } = await sample.serve();
  const next = await sample.candidate();
  await sample.service.importCandidate(next.source, next.revision);
  const publication = sample.service.publish({ ...identity, operationId: "concurrent", candidate: next.revision, expectedRevision: 0 });
  await Promise.all(Array.from({ length: 40 }, async () => {
    assert.equal(await (await fetch(`${base}/health`)).text(), "healthy");
    const asset = await fetch(`${base}/_rabiroute/web/${baseline}/web/assets/lazy.js`);
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /old/);
  }));
  await publication;
  const head = await fetch(`${base}/_rabiroute/web/${next.revision}/web/assets/lazy.js`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.match(head.headers.get("cache-control")!, /immutable/);
  assert.equal((await fetch(`${base}/_rabiroute/host/web-patches`, { method: "POST" })).status, 403);
  assert.equal((await fetch(`${base}/api/web-patches/operations/concurrent`)).status, 200);
});

type CapacityFixture = Awaited<ReturnType<typeof fixture>>;

async function retainCandidateHistory(sample: CapacityFixture, count: number, prefix: string) {
  const retained: Array<{ revision: string; source: string; manifest: string }> = [];
  for (let index = 0; index < count; index++) {
    const next = await sample.candidate(`${prefix}-${index}`);
    const destination = path.join(sample.service.candidates, next.revision);
    await fs.cp(next.source, destination, { recursive: true, errorOnExist: true, force: false });
    retained.push({ revision: next.revision, source: next.source, manifest: await fs.readFile(path.join(destination, "manifest.json"), "utf8") });
  }
  return retained;
}

test("capacity: foreign backend history does not consume current slots or read foreign payloads", async context => {
  const sample = await fixture(context), originalBackendSource = await fs.readFile(path.join(sample.packageRoot, "dist/manager.js"));
  await sample.write("dist/manager.js", "export const version = 2;");
  const retained = await retainCandidateHistory(sample, 65, "foreign");
  const foreignBackend = JSON.parse(retained[0]!.manifest).backend;
  await fs.writeFile(path.join(sample.packageRoot, "dist/manager.js"), originalBackendSource);
  const evidencePath = path.join(sample.stateRoot, "states", foreignBackend + ".json");
  await fs.mkdir(path.dirname(evidencePath), { recursive: true });
  const evidence = '{"unknownOldReceipt":"preserve exactly"}'; await fs.writeFile(evidencePath, evidence);
  const next = await sample.candidate("current-after-history"), roots = retained.map(item => path.join(sample.service.candidates, item.revision) + path.sep);
  let payloadReads = 0;
  const originalRead = fs.readFile.bind(fs), originalStream = nativeFs.createReadStream;
  const read = context.mock.method(fs, "readFile", (async (...args: Parameters<typeof fs.readFile>) => {
    if (roots.some(root => String(args[0]).startsWith(root)) && !String(args[0]).endsWith("manifest.json")) payloadReads++;
    return originalRead(...args);
  }) as typeof fs.readFile);
  const stream = context.mock.method(nativeFs, "createReadStream", ((filename: nativeFs.PathLike, options?: Parameters<typeof nativeFs.createReadStream>[1]) => {
    if (roots.some(root => String(filename).startsWith(root))) payloadReads++;
    return originalStream(filename, options);
  }) as typeof nativeFs.createReadStream); syncBuiltinESMExports();
  try { await sample.service.importCandidate(next.source, next.revision); }
  finally { read.mock.restore(); stream.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(payloadReads, 0);
  for (const old of retained) assert.equal(await fs.readFile(path.join(sample.service.candidates, old.revision, "manifest.json"), "utf8"), old.manifest);
  assert.equal(await fs.readFile(evidencePath, "utf8"), evidence);
  assert.equal((await sample.service.staticManifest(next.revision)).backend, sample.service.status().backend);
});

test("capacity: a full current backend rejects new imports but preserves existing reads and idempotency", async context => {
  const sample = await fixture(context), active = sample.service.status().active!;
  const retained = await retainCandidateHistory(sample, 63, "current-full"), next = await sample.candidate("too-many");
  await assert.rejects(sample.service.importCandidate(next.source, next.revision), /retention limit/);
  await sample.service.importCandidate(retained[0]!.source, retained[0]!.revision);
  assert.equal((await sample.service.staticManifest(active)).backend, sample.service.status().backend);
  assert.equal((await sample.readAsset(active, "docs/guide.md")).body, "old guide");
  assert.equal(sample.service.status().active, active);
  assert.equal((await fs.readdir(sample.service.candidates)).filter(name => /^[a-f0-9]{64}$/.test(name)).length, 64);
});

test("capacity: an existing baseline still initializes when historical current-backend count already exceeds 64", async context => {
  const sample = await fixture(context), active = sample.service.status().active!;
  const retained = await retainCandidateHistory(sample, 65, "overfull");
  await sample.write("ribiwebgui/dist/assets/lazy.js", 'export const value = "old";'); await sample.write("docs/guide.md", "old guide");
  const restarted = sample.start(); await restarted.ready;
  assert.equal(restarted.status().state, "ready", restarted.status().error); assert.equal(restarted.status().active, active);
  await restarted.importCandidate(retained[0]!.source, retained[0]!.revision);
  assert.equal((await restarted.staticManifest(active)).backend, restarted.status().backend);
  const next = await sample.candidate("new-overfull");
  await assert.rejects(restarted.importCandidate(next.source, next.revision), /retention limit/);
  assert.equal(sample.service.status().active, active);
});

test("capacity: a real cold owner serves its new installed baseline despite full history and rejects optional imports", async context => {
  const sample = await fixture(context); await retainCandidateHistory(sample, 63, "cold-full");
  const next = await sample.candidate("new-installed-baseline");
  await sample.service.stop(); assert.equal(sample.service.status().active !== next.revision, true);
  const restarted = sample.start(); await restarted.ready;
  assert.equal(restarted.status().state, "ready", restarted.status().error); assert.equal(restarted.status().active, next.revision);
  const { base } = await sample.serve(restarted);
  const shell = await fetch(base + "/"); assert.equal(shell.status, 200); assert.match(await shell.text(), new RegExp(`data-rabi-web-release="${next.revision}"`));
  const asset = await fetch(`${base}/_rabiroute/web/${next.revision}/web/assets/lazy.js`); assert.equal(asset.status, 200); assert.match(await asset.text(), /new-installed-baseline/);
  const state = await fetch(base + "/api/web-patches"); assert.equal(state.status, 200); assert.equal((await state.json()).data.active, next.revision);
  const optional = await sample.candidate("optional-after-cold-full");
  await assert.rejects(restarted.importCandidate(optional.source, optional.revision), /retention limit/);
  const after = await fetch(base + "/"); assert.equal(after.status, 200); assert.match(await after.text(), new RegExp(next.revision));
  assert.equal(restarted.status().active, next.revision);
});


test("capacity: optional imports wait for installed baseline readiness before checking their final slot", async context => {
  const sample = await fixture(context); await retainCandidateHistory(sample, 62, "baseline-order");
  const baseline = await sample.candidate("baseline-last-slot"), next = await sample.candidate("early-import");
  await sample.write("ribiwebgui/dist/assets/lazy.js", 'export const value = "baseline-last-slot";'); await sample.write("docs/guide.md", "baseline-last-slot guide");
  const entered = gate(), release = gate(), originalCopy = fs.copyFile.bind(fs); let held = false, importingCopies = 0;
  const copy = context.mock.method(fs, "copyFile", async (source: Parameters<typeof fs.copyFile>[0], destination: Parameters<typeof fs.copyFile>[1]) => {
    await originalCopy(source, destination);
    if (String(destination).includes(path.sep + ".import-")) importingCopies++;
    if (!held && String(destination).startsWith(sample.service.candidates) && String(destination).includes(path.sep + ".staging-")) { held = true; entered.resolve(); await release.promise; }
  });
  const restarted = sample.start(), importing = restarted.importCandidate(next.source, next.revision);
  const outcome = importing.then(() => ({ ok: true, error: undefined }), error => ({ ok: false, error }));
  try { await entered.promise; await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(importingCopies, 0); }
  finally { release.resolve(); }
  await restarted.ready; const result = await outcome; copy.mock.restore();
  assert.equal(restarted.status().state, "ready", restarted.status().error); assert.equal(restarted.status().baseline, baseline.revision);
  assert.equal(result.ok, false); assert.match(String(result.error), /retention limit/);
  assert.equal((await fs.readdir(sample.service.candidates)).filter(name => /^[a-f0-9]{64}$/.test(name)).length, 64);
});

test("capacity: two concurrent imports serialize the final current-backend slot", async context => {
  const sample = await fixture(context); await retainCandidateHistory(sample, 62, "import-order");
  const first = await sample.candidate("first-last-slot"), second = await sample.candidate("second-last-slot");
  const results = await Promise.allSettled([sample.service.importCandidate(first.source, first.revision), sample.service.importCandidate(second.source, second.revision)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const failed = results.find(result => result.status === "rejected"); assert.ok(failed && failed.status === "rejected"); assert.match(String(failed.reason), /retention limit/);
  assert.equal((await fs.readdir(sample.service.candidates)).filter(name => /^[a-f0-9]{64}$/.test(name)).length, 64);
});

test("capacity: invalid manifest history is retained but cannot consume records or admit invalid new input", async context => {
  const sample = await fixture(context); await retainCandidateHistory(sample, 62, "usable");
  const corrupt = await sample.candidate("corrupt-cache"), corruptRoot = path.join(sample.service.candidates, corrupt.revision);
  await fs.cp(corrupt.source, corruptRoot, { recursive: true, errorOnExist: true, force: false });
  await fs.writeFile(path.join(corruptRoot, "manifest.json"), "existing-corrupt-manifest");
  const unknown = path.join(sample.service.candidates, "f".repeat(64)); await fs.mkdir(unknown); await fs.writeFile(path.join(unknown, "manifest.json"), "unknown-evidence");
  const next = await sample.candidate("valid-after-corruption"); await sample.service.importCandidate(next.source, next.revision);
  assert.equal(await fs.readFile(path.join(corruptRoot, "manifest.json"), "utf8"), "existing-corrupt-manifest");
  assert.equal(await fs.readFile(path.join(unknown, "manifest.json"), "utf8"), "unknown-evidence");
  const invalid = await sample.candidate("invalid-new"); await fs.writeFile(path.join(invalid.source, "docs/guide.md"), "invalid-input");
  await assert.rejects(sample.service.importCandidate(invalid.source, invalid.revision), /verification/);
  await assert.rejects(fs.stat(path.join(sample.service.candidates, invalid.revision)), { code: "ENOENT" });
});

test("capacity: current-backend quota counts manifest records even when existing payload access is refused", async context => {
  const sample = await fixture(context); await retainCandidateHistory(sample, 63, "manifest-records");
  const next = await sample.candidate("beyond-manifest-records"), originalStat = fs.stat.bind(fs);
  let payloadAttempts = 0;
  const stats = context.mock.method(fs, "stat", (async (...args: Parameters<typeof fs.stat>) => {
    const parts = path.relative(sample.service.candidates, String(args[0])).split(path.sep);
    if (parts.length > 1 && /^[a-f0-9]{64}$/.test(parts[0]!) && parts[1] !== "manifest.json") { payloadAttempts++; throw new Error("Existing payload access refused"); }
    return originalStat(...args);
  }) as typeof fs.stat);
  try {
    await assert.rejects(sample.service.importCandidate(next.source, next.revision), /retention limit/);
    assert.equal(payloadAttempts, 0);
    await assert.rejects(verifyWebPatch(path.join(sample.service.candidates, sample.service.status().active!), sample.service.status().active!), /Existing payload access refused/);
    assert.ok(payloadAttempts > 0);
  } finally { stats.mock.restore(); }
  assert.equal(sample.service.status().state, "ready");
});


test("one cold manifest verification serves parallel readers while completed results and other revisions remain independent", async context => {
  const sample = await fixture(context), first = await sample.candidate("shared-first"); await sample.service.importCandidate(first.source, first.revision);
  const second = await sample.candidate("shared-second"); await sample.service.importCandidate(second.source, second.revision);
  const originalRead = fs.readFile.bind(fs), counts = new Map<string, number>();
  const mock = context.mock.method(fs, "readFile", (async (...args: Parameters<typeof fs.readFile>) => {
    const filename = String(args[0]);
    for (const revision of [first.revision, second.revision]) if (filename === path.join(sample.service.candidates, revision, "manifest.json")) counts.set(revision, (counts.get(revision) ?? 0) + 1);
    return originalRead(...args);
  }) as typeof fs.readFile);
  try {
    const firstValues = await Promise.all(Array.from({ length: 16 }, () => sample.service.staticManifest(first.revision)));
    assert.equal(counts.get(first.revision), 1);
    assert.ok(firstValues.every(value => value.backend === sample.service.status().backend));
    (firstValues[0].files as Array<{ path: string }>)[0].path = "caller-only";
    assert.notEqual((await sample.service.staticManifest(first.revision)).files[0].path, "caller-only");
    assert.equal(counts.get(first.revision), 1, "the completed manifest retains its original cache");
    const results = await Promise.all([sample.service.staticManifest(first.revision), sample.service.staticManifest(second.revision)]);
    assert.equal(counts.get(second.revision), 1); assert.notDeepEqual(results[0].files, results[1].files);
    assert.equal(sample.service.status().revision, 0, "reads do not publish or advance the original release receipt");
  } finally { mock.mock.restore(); }
});

test("failed shared verification leaves no failed cache entry and the original revision can be repaired and read", async context => {
  const sample = await fixture(context), next = await sample.candidate("repair-shared"); await sample.service.importCandidate(next.source, next.revision);
  const directory = path.join(sample.service.candidates, next.revision), file = path.join(directory, "docs/guide.md"), original = await fs.readFile(file);
  await fs.writeFile(file, "bad"); let reads = 0; const read = fs.readFile.bind(fs);
  const mock = context.mock.method(fs, "readFile", (async (...args: Parameters<typeof fs.readFile>) => { if (String(args[0]) === path.join(directory, "manifest.json")) reads++; return read(...args); }) as typeof fs.readFile);
  try {
    const failed = await Promise.allSettled(Array.from({ length: 16 }, () => sample.service.staticManifest(next.revision)));
    assert.ok(failed.every(value => value.status === "rejected")); assert.equal(reads, 1);
    await fs.writeFile(file, original);
    const recovered = await sample.service.staticManifest(next.revision); assert.equal(recovered.backend, sample.service.status().backend); assert.equal(reads, 2);
    assert.equal(sample.service.status().state, "ready"); assert.equal(sample.service.status().revision, 0);
    assert.equal((await sample.service.staticManifest(next.revision)).backend, recovered.backend); assert.equal(reads, 2);
  } finally { mock.mock.restore(); }
});


for (const badRecord of ["entry", "sha256", "size"] as const) test(`mixed full-root baseline keeps self-contained packages and bad neighbors local with all legacy/resource hashes (${badRecord})`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabi-mixed-native-web-')), packageRoot = path.join(root, 'package');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const put = async (name: string, bytes: string | Buffer) => { const target = path.join(packageRoot, name); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes); };
  await put('dist/manager.js', 'export const fixture=true;');
  await put('ribiwebgui/dist/index.html', '<html><head><link href="./assets/shell.css"></head><body><script type="module" src="./assets/shell.js"></script></body></html>');
  await put('ribiwebgui/dist/assets/shell.js', 'export const shell=true;'); await put('ribiwebgui/dist/assets/shell.css', 'body{color:red}'); await put('docs/guide.md', 'Fixture guide'); await put('assets/icon.svg', '<svg/>');
  for (let index=0;index<25;index++) {
    const id='fixture.legacy-'+index;
    await put(`dist/plugins/packages/${id}/1.0.0/rabi.plugin.json`, JSON.stringify({id,version:'1.0.0',entries:{web:{module:'web/client.mjs'}}}));
    await put(`dist/plugins/packages/${id}/1.0.0/web/client.mjs`, `export { activate } from "/assets/legacy-${index}.js";\n`);
    await put(`ribiwebgui/dist/assets/legacy-${index}.js`, 'export function activate() {}');
  }
  const self='fixture.self', bad='fixture.bad-self';
  const selfFiles=[
    ['client.mjs',Buffer.from('export {activate} from "./assets/page.mjs";'),'text/javascript; charset=utf-8'],
    ['assets/page.mjs',Buffer.from('export function activate(){};export const lazy=()=>import("./lazy.mjs");'),'text/javascript; charset=utf-8'],
    ['assets/lazy.mjs',Buffer.from('export const loaded=true;'),'text/javascript; charset=utf-8'],
    ['assets/style.css',Buffer.from('.fixture{color:blue}'),'text/css; charset=utf-8'],
    ['assets/icon.svg',Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),'image/svg+xml'],
    ['assets/font.woff2',Buffer.from([1,2,3]),'font/woff2'],['assets/worker.mjs',Buffer.from('self.onmessage=()=>self.postMessage(1);'),'text/javascript; charset=utf-8']
  ] as const;
  const fullManifest=(id:string)=>({schemaVersion:2,id,version:'1.0.0',entries:{manager:{execution:'in_process',module:'./manager.mjs'},web:{execution:'in_process',module:'./web/client.mjs'}},provides:[],requires:[],optional:[],permissions:[]});
  const closure={schemaVersion:1,kind:'rabi-plugin-web',pluginId:self,version:'1.0.0',entry:'client.mjs',backend:{pluginId:self,version:'1.0.0'},runtime:{abi:'rabi-web-runtime/1',imports:[]},styles:['assets/style.css'],files:selfFiles.map(([name,bytes,contentType])=>({path:name,size:bytes.length,sha256:webPatchHash(bytes),contentType}))};
  for(const id of [self,bad]){
    await put(`dist/plugins/packages/${id}/1.0.0/rabi.plugin.json`,JSON.stringify(fullManifest(id)));await put(`dist/plugins/packages/${id}/1.0.0/manager.mjs`,'export function activate() {}');
    for(const [name,bytes] of selfFiles)await put(`dist/plugins/packages/${id}/1.0.0/web/${name}`,bytes);
    await put(`dist/plugins/packages/${id}/1.0.0/web/module.json`,JSON.stringify(id===self?closure:{...closure,pluginId:id,backend:{pluginId:id,version:'1.0.0'},...(badRecord==='entry'?{entry:'../escape.mjs'}:{files:closure.files.map((file,index)=>index?file:{...file,...(badRecord==='sha256'?{sha256:'0'.repeat(64)}:{size:file.size+1})})})}));
  }
  await put('dist/plugins/packages/fixture.bad-json/1.0.0/rabi.plugin.json', '{bad package JSON');
  await put(`dist/plugins/packages/${self}/1.0.0/backend-large.bin`, Buffer.alloc(1024 * 1024));
  let repeatedBackendReads = 0, repeatedPackageCopies = 0;
  const originalRead = fs.readFile.bind(fs), originalCopy = fs.copyFile.bind(fs);
  const read = t.mock.method(fs, 'readFile', (async (...args: Parameters<typeof fs.readFile>) => {
    const filename = String(args[0]);
    if (filename.includes('dist' + path.sep + 'plugins' + path.sep + 'packages') && /(?:manager\.mjs|backend-large\.bin)$/.test(filename)) {
      repeatedBackendReads++; throw new Error('Web collector must not read the backend package again.');
    }
    return originalRead(...args);
  }) as typeof fs.readFile);
  const copy = t.mock.method(fs, 'copyFile', (async (...args: Parameters<typeof fs.copyFile>) => {
    if (String(args[0]).includes('dist' + path.sep + 'plugins' + path.sep + 'packages')) { repeatedPackageCopies++; throw new Error('Web collector must not copy packages.'); }
    return originalCopy(...args);
  }) as typeof fs.copyFile);
  const service = new WebPatchService({packageRoot,stateRoot:path.join(root,'state'),identity:()=>identity,serialize:async(_generation,run)=>run()});t.after(()=>service.stop());
  try { await service.ready; assert.equal(service.status().state,'ready',service.status().error); assert.equal(repeatedBackendReads,0);assert.equal(repeatedPackageCopies,0); }
  finally { read.mock.restore();copy.mock.restore(); }
  const revision=service.status().active!;assert.match(revision,/^[a-f0-9]{64}$/);
  const baseline=await service.staticManifest(revision);assert.equal(baseline.modules.length,25);assert(!baseline.modules.some(item=>item.pluginId===self||item.pluginId===bad));
  assert(baseline.moduleDiagnostics?.some(item=>item.pluginId===bad));assert(!baseline.moduleDiagnostics?.some(item=>item.pluginId===self));
  assert(baseline.moduleDiagnostics?.some(item=>item.pluginId==='fixture.bad-json'));
  const catalog=new PluginPackageCatalog([path.join(packageRoot,'dist/plugins/packages')]);t.after(()=>catalog.dispose());
  const profilePath=path.join(root,'profile.json');await fs.writeFile(profilePath,JSON.stringify({schemaVersion:2,readyRequires:[],instances:[self,bad].map(id=>({id:'manager:'+id,package:id,version:'1.0.0',enabled:true,config:{},grants:[]}))}));
  const loaded=await loadPluginProfile({profilePath,packageCatalog:catalog,runtimeRoot:path.join(root,'runtime'),host:'manager'}),runtime=new GenerationRuntime({host:'manager'});t.after(()=>runtime.dispose());
  const generation=await runtime.switch(loaded.candidates),modules=new WebPluginModuleRegistry();modules.update(loaded,generation.generation);
  const selfModule=modules.list().find(item=>item.pluginId===self)!;assert.equal(selfModule.resourceMode,'package');
  const badModule=modules.list().find(item=>item.pluginId===bad)!;assert.equal(badModule.resourceMode,'package');assert.match(badModule.resourceIssue??'',/manifest|entry/i);
  const staticOwner=new NativeWebguiStaticOwner({packageRoot,webuiDistPath:path.join(packageRoot,'ribiwebgui/dist'),patches:service,isControlPath:value=>value.startsWith('/api/')});
  const registry=new ManagerPluginRouteRegistry(),statics=createWebguiStaticOperations(staticOwner);
  const registrations=[registry.registerHttpProxies('mixed.static',[...statics.resources,statics.fallback]),registry.registerOperations('mixed.modules',createPluginCatalogOperations({runtime,renderCatalog:async()=>{throw new Error("This resource fixture does not invoke the contribution catalog.");},root:()=>packageRoot,webModules:{list:release=>service.modules(modules.list(),release),read:async(id,rev,filename)=>await service.module(modules.list(),id,rev,filename)??modules.read(id,rev,filename)}}))];
  const server=http.createServer((request,response)=>{if(!registry.handle(request,new URL(request.url!,'http://fixture'),response))response.writeHead(404).end();});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await Promise.all(registrations.map(item=>item.dispose()));await new Promise<void>(resolve=>server.close(()=>resolve()));assert.equal(staticOwner.activeFileCount(),0);});
  const base='http://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port;
  const badResource=await fetch(`${base}/api/plugins/modules/${badModule.id}/${badModule.rev}/web/client.mjs`);assert.equal(badResource.status,404);
  const document=await fetch(base+'/');assert.equal(document.status,200);assert.equal(document.headers.get('x-rabiroute-web-revision'),revision);assert.match(await document.text(),new RegExp('data-rabi-web-release="'+revision+'"'));
  for(const query of ['', '?webRelease='+revision]){
    const response=await fetch(base+'/api/plugins/modules'+query);assert.equal(response.status,200);const listed=(await response.json()).data.modules;
    const descriptor=listed.find((item:{pluginId:string})=>item.pluginId===self);assert.equal(descriptor.rev,selfModule.rev);assert.equal(descriptor.resourceMode,'package');
    for(const [filename,bytes,contentType] of selfFiles){const resource=await fetch(`${base}/api/plugins/modules/${descriptor.id}/${descriptor.rev}/web/${filename}`);assert.equal(resource.status,200);assert.equal(resource.headers.get('content-type'),contentType);assert.equal(webPatchHash(Buffer.from(await resource.arrayBuffer())),webPatchHash(bytes));}
  }
  for(const record of baseline.files){const response=await fetch(`${base}/_rabiroute/web/${revision}/${record.path}`);assert.equal(response.status,200);assert.equal(response.headers.get('x-rabiroute-web-revision'),revision);const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.length,record.size);assert.equal(webPatchHash(bytes),record.sha256);}
});


test("unprepared Web collector isolates outside links and misplaced package identities", async t => {
  const sample = await fixture(t);
  const put = sample.write;
  const base = "dist/plugins/packages/";
  const bytes = "export function activate(){}";
  const closure = (id: string) => ({ schemaVersion: 1, kind: "rabi-plugin-web", pluginId: id, version: "1.0.0",
    entry: "client.mjs", backend: { pluginId: id, version: "1.0.0" }, runtime: { abi: "rabi-web-runtime/1", imports: [] },
    styles: [], files: [{ path: "client.mjs", size: Buffer.byteLength(bytes), sha256: webPatchHash(bytes), contentType: "text/javascript" }] });
  for (const id of ["fixture.healthy", "fixture.link-leaf", "fixture.link-parent", "fixture.link-manifest", "fixture.wrong-directory"]) {
    const declared = id === "fixture.wrong-directory" ? "fixture.claimed-owner" : id;
    await put(base + id + "/1.0.0/rabi.plugin.json", JSON.stringify({ id: declared, version: "1.0.0", entries: { web: { module: "web/client.mjs" } } }));
    await put(base + id + "/1.0.0/web/client.mjs", bytes);
    await put(base + id + "/1.0.0/web/module.json", JSON.stringify(closure(declared)));
  }
  const outside = path.join(sample.root, "outside-web"); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "client.mjs"), bytes);
  await fs.writeFile(path.join(outside, "module.json"), JSON.stringify(closure("fixture.link-parent")));
  // The pre-existing backend fingerprint rejects links. Insert them after that
  // owner finishes so this fixture specifically exercises the unpacked collector.
  const originalRealpath = fs.realpath.bind(fs);
  const realpath = t.mock.method(fs, "realpath", (async (...args: Parameters<typeof fs.realpath>) => {
    const name = String(args[0]);
    if (name.endsWith(path.join("fixture.link-leaf", "1.0.0", "web", "client.mjs"))) return path.join(outside, "client.mjs");
    if (name.endsWith(path.join("fixture.link-manifest", "1.0.0", "web", "module.json"))) return path.join(outside, "module.json");
    return originalRealpath(...args);
  }) as typeof fs.realpath);
  const originalCopy = fs.copyFile.bind(fs); let links: Promise<void> | undefined;
  const copy = t.mock.method(fs, "copyFile", async (...args: Parameters<typeof fs.copyFile>) => {
    links ??= (async () => {
      // Windows file symlinks require a privilege absent from this test user.
      // Leaf/manifest realpath resolution is injected above, while this parent
      // junction is an actual filesystem redirect and needs no such privilege.
      const parent = path.join(sample.packageRoot, base, "fixture.link-parent/1.0.0/web");
      await fs.rm(parent, { recursive: true }); await fs.symlink(outside, parent, "junction");
    })();
    await links; return originalCopy(...args);
  });
  try {
    const output = path.join(sample.root, "collector-paths");
    const revision = await buildWebPatch(sample.packageRoot, output);
    const result = await verifyWebPatch(path.join(output, revision), revision);
    assert(result.modules.some(item => item.pluginId === "example"), "legacy neighbor remains available");
    assert(!result.moduleDiagnostics?.some(item => item.pluginId === "fixture.healthy"));
    for (const id of ["fixture.link-leaf", "fixture.link-parent", "fixture.link-manifest"]) {
      assert(result.moduleDiagnostics?.some(item => item.pluginId === id && /escapes|plain file/.test(item.message)), id);
    }
    assert(result.moduleDiagnostics?.some(item => /identity differs/.test(item.message)));
    assert(result.files.some(item => item.path === "web/index.html"));
  } finally { copy.mock.restore(); realpath.mock.restore(); }
});
