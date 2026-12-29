import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import ts from "typescript";
import { GenerationRuntime } from "../plugin-kernel/generationRuntime.js";
import type { PluginCandidate } from "../plugin-kernel/types.js";
import { createPluginReconciliationPublicationFence } from "./pluginProfilePublication.js";

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

// Run the Manager's real serialized reconciliation, with no package workers, network or user profile.
const source = fs.readFileSync(new URL("./controlPlaneRoutes.ts", import.meta.url), "utf8");
const begin = source.indexOf("  const reconcileManagerPlugins = (");
const end = source.indexOf('  managerRuntimeOwner.register("manager_plugin_reconciliation"', begin);
assert.ok(begin > 0 && end > begin);
const ports = `
  const { managerPluginKernel, state, selected, path, createPluginReconciliationPublicationFence } = deps;
  let managerPluginReconciliationTail = Promise.resolve(), pendingManagerPluginProfile, loadedManagerPluginProfile,
    desiredPackageVersions, startupRequiredGenerationId, installedAgentDescriptors, installedGatewayEndpointTypes,
    installedEndpointRouteDeclarations, releaseAgentMetadataProjection, shuttingDown = false, managerReadOnly = false;
  const managerServicesReady = true, managerPluginDiagnostics = [], managerPluginProfilePath = "fixture", rootDir = ".";
  const managerPluginPackageCatalog = { acceptsRevision: () => state.approved };
  const managerPluginSettings = {
    async snapshotForCatalog(catalog) {
      if (catalog !== managerPluginPackageCatalog) throw Error("wrong catalog");
      state.snapshots++;
      return { profile: { instances: [], readyRequires: [] }, revision: state.revision, diagnostics: [] };
    },
    async assertRevision(expected) {
      state.rechecks++;
      if (expected !== state.revision) throw Error("settings changed");
    }
  };
  const loadPluginProfile = async ({ profile }) => ({
    profile, candidates: selected(), packages: [{ package: {} }], loadFailures: state.loadFailed ? [{ error: { message: "load failure" } }] : []
  });
  const pluginProfilePackageResolution = () => ({}), updateRuntime = { ctx: { busy: () => state.busy } };
  const readInstalledGatewayEndpointTypes = async () => ({ types: [], diagnostics: [] });
  const readInstalledEndpointRouteDeclarations = async () => ({ declarations: [], diagnostics: [] });
  const loadInstalledAgentManagerDescriptors = async () => ({ descriptors: [], diagnostics: [] });
  const installAgentAdapterManifestReader = () => () => {};
  const syncRunningGateways = () => {}, refreshStartupPresentation = () => {}, capturePluginGeneration = () => {};
  const managerOperationalLog = { record() {} }, managerOperationalError = e => e, publishManagerEvent = () => {};
  const developerCandidateAdmission = { async prepareSelection(candidates) {
    return { candidates, diagnostics: [], failures: state.denied ? [{ reason: "denied" }] : [],
      assertCurrent() { if (!state.authorized) throw Error("revoked"); } };
  } };
  ${source.slice(begin, end)}
  return { reconcile: reconcileManagerPlugins, tail: () => managerPluginReconciliationTail,
    stop() { shuttingDown = true; }, readOnly() { managerReadOnly = true; } };
`;
const createManager = new Function("deps", ts.transpileModule(ports, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
}).outputText) as (deps: object) => {
  reconcile(reason: string, options?: object): Promise<void>;
  tail(): Promise<void>;
  stop(): void;
  readOnly(): void;
};

const scenarios = [
  "confirmed", "failed-disposer", "replacement-pending", "replacement-failed", "unrelated-error", "unrelated-worker", "new-version", "manual",
  "disabled", "different-bytes", "new-settings", "unavailable", "denied", "read-only", "shutdown", "busy",
  "revoked-at-prepare", "edited-at-prepare", "unapproved-at-prepare", "shutdown-at-prepare", "busy-at-prepare",
  "optional-consumer", "superseded", "restart-fails"
] as const;
for (const scenario of scenarios) test(`Manager startup handoff: ${scenario}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const retiring = deferred(), receipt = deferred(), replacementReceipt = deferred();
  const waitsForReplacement = scenario === "replacement-pending" || scenario === "replacement-failed";
  const state = {
    revision: "initial", snapshots: 0, rechecks: 0, approved: true, authorized: true,
    busy: false, denied: false, loadFailed: false, enabled: true, source: "before", worker: "original"
  };
  const selected = (): PluginCandidate[] => {
    const candidate = (instanceId: string, pluginId: string, revision: string, provides: string[],
      requires: string[] = [], optional: string[] = []): PluginCandidate => ({
      instanceId, revision, config: {}, entry: { execution: "in_process", path: "fixture.mjs" },
      manifest: { schemaVersion: 2, id: pluginId,
        version: scenario === "new-version" && instanceId === "worker" && state.source === "after" ? "2.0.0" : "1.0.0",
        entries: { manager: { execution: "in_process", module: "./fixture.mjs" } },
        provides, requires, optional, permissions: [] }
    });
    const items = [candidate("source", "io.test.source", state.source, ["test.source@1"])];
    if (state.enabled) items.push(candidate("worker", scenario === "unrelated-worker" ? "io.test.worker"
      : "io.rabiroute.endpoint.heartbeat", state.worker, ["endpoint.heartbeat@1"], ["test.source@1"]));
    if (scenario === "optional-consumer") items.push(candidate("consumer", "io.test.consumer", "1", [], [], ["endpoint.heartbeat@1"]));
    return items;
  };
  let prepared = 0, started = 0, inFlight = 0, concurrent = 0, switches = 0;
  let manager: ReturnType<typeof createManager>;
  const kernel = new GenerationRuntime({ host: "manager", executor: {
    async prepare(candidate) {
      if (candidate.instanceId !== "worker") return { activate(context) {
        for (const name of candidate.manifest.provides) context.services.provide(name, {});
      } };
      const attempt = ++prepared;
      if (attempt === 3) {
        if (scenario === "revoked-at-prepare") state.authorized = false;
        if (scenario === "edited-at-prepare") state.revision = "edited";
        if (scenario === "unapproved-at-prepare") state.approved = false;
        if (scenario === "shutdown-at-prepare") manager.stop();
        if (scenario === "busy-at-prepare") state.busy = true;
      }
      return { activate(context) {
        context.services.provide("endpoint.heartbeat@1", {});
        context.publication.add({ publish() {}, rollback() {},
          afterPublish({ previousRetirement }) {
            void previousRetirement.then(() => {
              if (attempt === 3 && scenario === "restart-fails") context.lifecycle.fail(new Error("start failed"));
              else started++;
            }, error => context.lifecycle.fail(scenario === "unrelated-error" ? new Error(error.message) : error));
          },
          async retire() {
            if (attempt === 2 && waitsForReplacement) {
              await replacementReceipt.promise;
              if (scenario === "replacement-failed") throw Error("replacement failed disposal");
              return;
            }
            if (attempt !== 1) return;
            retiring.release();
            await receipt.promise;
            if (scenario === "failed-disposer") throw Error("failed disposal");
          }
        }, "exclusive schedule");
      } };
    }
  } });
  const switchKernel = kernel.switch.bind(kernel);
  kernel.switch = async (...args) => {
    switches++;
    concurrent = Math.max(concurrent, ++inFlight);
    try { return await switchKernel(...args); } finally { inFlight--; }
  };
  manager = createManager({ managerPluginKernel: kernel, state, selected, path, createPluginReconciliationPublicationFence });
  await manager.reconcile("initial");
  await kernel.settle();
  state.source = "after";
  await manager.reconcile("committed settings", scenario === "manual" ? { invocation: { assertCurrent() {} } } : {});
  await retiring.promise;
  t.mock.timers.tick(5_000);
  await turn();
  const worker = () => kernel.current().records.find(r => r.identity.instanceId === "worker");
  assert.equal(worker()?.error?.code, "runtime_failed");
  assert.equal(kernel.pendingRetirements().length, waitsForReplacement ? 2 : 1);
  assert.equal(started, 1);
  assert.equal(switches, 2);
  if (scenario === "disabled") state.enabled = false;
  if (scenario === "different-bytes") state.worker = "substituted";
  if (scenario === "new-settings") state.revision = "replacement";
  if (scenario === "unavailable") state.loadFailed = true;
  if (scenario === "denied") state.denied = true;
  if (scenario === "read-only") manager.readOnly();
  if (scenario === "shutdown") manager.stop();
  if (scenario === "busy") state.busy = true;
  if (scenario === "superseded") await kernel.switch([]);
  receipt.release();
  await turn();
  if (waitsForReplacement) {
    t.mock.timers.tick(5_000);
    await turn();
    assert.equal(kernel.pendingRetirements().length, 1);
    assert.equal(started, 1);
    assert.equal(switches, 2);
    replacementReceipt.release();
    await turn();
  }
  await manager.tail();
  await turn();
  await manager.tail();
  assert.equal(concurrent, 1);
  if (scenario === "confirmed" || scenario === "replacement-pending") {
    assert.equal(state.snapshots, 3);
    assert.equal(state.rechecks, 1);
    assert.equal(switches, 3);
    assert.equal(started, 2);
    assert.equal(worker()?.status, "active");
  } else {
    assert.equal(started, 1);
    assert.notEqual(worker()?.status, "active");
    const preparedAgain = scenario.endsWith("-at-prepare") || scenario === "restart-fails";
    assert.equal(prepared, preparedAgain ? 3 : 2);
    assert.ok(switches <= 3);
  }
  if (scenario === "failed-disposer" || scenario === "replacement-failed") {
    assert.equal(kernel.pendingRetirements().length, 1);
    await assert.rejects(kernel.dispose(), /Plugin cleanup failed during shutdown/);
  } else await kernel.dispose();
});
