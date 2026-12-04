import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { captureGatewayDiagnosticsWorkerInput, type GatewayDiagnosticsWorkerInput } from "./gatewayDiagnosticsSnapshot.js";
import { buildIsolatedGatewayDiagnosticsSnapshot } from "./gatewayDiagnosticsSnapshotWorker.js";
import { roleInfoPayload } from "./roleInfoPayload.js";
import { RuntimeRegistry, type GatewayRuntime } from "./runtimeRegistry.js";
import type { RouteCatalogPersonaPresentation } from "./routeCatalogTransaction.js";

test("diagnostics child receives persona content and replaces it between jobs", () => {
  const previousMode = process.env.RABIROUTE_MANAGER_READ_PROCESS;
  process.env.RABIROUTE_MANAGER_READ_PROCESS = "1";
  try {
    const root = path.resolve("diagnostics-fixture");
    const rolesRoot = path.join(root, "data", "roles");
    const registry = new RuntimeRegistry();
    registry.set({ id: "route-a", gatewayPort: 8791, agentRoleId: "Rabi", rolesDir: rolesRoot });
    const presentations: RouteCatalogPersonaPresentation[] = [{
      rolesRoot, roleId: "Rabi", isPersona: true, displayName: "Rabi",
      avatarConfigured: true, avatarVersion: "1-2", speech: { voiceReady: false },
      files: [{ fileName: "persona.md", exists: true, title: "Rabi",
        content: "# Rabi\n\nOriginal persona.", contentTruncated: false }]
    }];
    const input = captureGatewayDiagnosticsWorkerInput(registry.values(), () => undefined, presentations);
    presentations.splice(0);
    let installed: readonly RouteCatalogPersonaPresentation[] = [];
    const context = {
      reset: (personas: readonly RouteCatalogPersonaPresentation[]) => { installed = personas; },
      install: () => undefined,
      runtimes: () => registry.values(),
      diagnostics: (runtime: GatewayRuntime) => roleInfoPayload(root, runtime.definition, {
        personaPresentations: installed
      }),
      summary: (runtime: GatewayRuntime) => roleInfoPayload(root, runtime.definition, {
        includeContents: false, personaPresentations: installed
      })
    };
    const result = buildIsolatedGatewayDiagnosticsSnapshot(input, context);
    assert.equal(result.diagnostics[0].selectedRoleContent, "# Rabi\n\nOriginal persona.");
    assert.equal(result.diagnostics[0].selectedRoleError, "");
    const options = result.diagnostics[0].options as Record<string, unknown>[];
    assert.equal(options.length, 1);
    assert.equal(options[0].avatarUrl, "/api/roles/Rabi/avatar?v=1-2");
    assert.equal(result.summary[0].selectedRoleTitle, "Rabi");
    assert.equal("selectedRoleContent" in result.summary[0], false);
    const next = buildIsolatedGatewayDiagnosticsSnapshot({ ...input, personaPresentations: [] }, context);
    assert.deepEqual(next.diagnostics[0].options, []);
    assert.equal(next.diagnostics[0].selectedRoleContent, "");
  } finally {
    if (previousMode === undefined) delete process.env.RABIROUTE_MANAGER_READ_PROCESS;
    else process.env.RABIROUTE_MANAGER_READ_PROCESS = previousMode;
  }
});

test("a diagnostics refresh reads each route status file once and shares the same NapCat projection", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-diagnostics-status-"));
  const previousMode = process.env.RABIROUTE_MANAGER_READ_PROCESS;
  const previousStateRoot = process.env.RABIROUTE_STATE_ROOT;
  process.env.RABIROUTE_MANAGER_READ_PROCESS = "1";
  process.env.RABIROUTE_STATE_ROOT = root;
  t.after(() => {
    if (previousMode === undefined) delete process.env.RABIROUTE_MANAGER_READ_PROCESS;
    else process.env.RABIROUTE_MANAGER_READ_PROCESS = previousMode;
    if (previousStateRoot === undefined) delete process.env.RABIROUTE_STATE_ROOT;
    else process.env.RABIROUTE_STATE_ROOT = previousStateRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const configs = ["alpha", "beta", "alpha", "missing"];
  const statusPath = (configName: string) => path.join(root, "data", "route", configName, "gateway-status.json");
  const writeStatus = (configName: string, port: number, connected: boolean) => {
    const file = statusPath(configName);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ napcat: { id: "default", gatewayPort: port, connected } }));
  };
  writeStatus("alpha", 8791, true);
  writeStatus("beta", 8792, true);
  const input: GatewayDiagnosticsWorkerInput = {
    personaPresentations: [],
    runtimes: configs.map((configName, index) => {
      const gatewayPort = configName === "alpha" ? 8791 : 8792 + index - 1;
      return {
        definition: { id: `fixture-${index}`, configName, gatewayPort, messageAdapterType: "napcat",
          napcatInstances: [{ id: "default", gatewayPort, httpUrl: "http://127.0.0.1:3000" }] },
        processPid: index < 2 ? 10_000 + index : null, readiness: index < 2 ? "ready" : "stopped",
        needsRestart: false, startedAt: null, stoppedAt: null, lastExit: null, endpoints: [], lastError: null, log: [], agentStates: {}
      };
    })
  };
  const reads: string[] = [];
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file: unknown, ...args: unknown[]) => {
    if (typeof file === "string" && path.basename(file) === "gateway-status.json") reads.push(file);
    return Reflect.apply(readFileSync, fs, [file, ...args]);
  });
  const { buildGatewayDiagnosticsWorkerSnapshot } = await import("./controlPlaneRoutes.js");
  const result = buildGatewayDiagnosticsWorkerSnapshot(input);
  const statuses = result.diagnostics.map(row => row.gatewayStatus as {
    statusPath: string; napcat: { connected: boolean }; napcatStartedInstanceCount: number;
    napcatInstances: { routeId: string; connected: boolean }[];
  });
  assert.deepEqual(reads, [statusPath("alpha"), statusPath("beta"), statusPath("missing")]);
  assert.deepEqual(statuses.map(status => status.statusPath), configs.map(statusPath));
  assert.deepEqual(statuses.map(status => status.napcat.connected), [true, true, true, false]);
  for (const status of statuses) {
    assert.equal(status.napcatStartedInstanceCount, 2);
    assert.deepEqual(status.napcatInstances.map(instance => instance.routeId), ["fixture-0", "fixture-1"]);
  }

  reads.length = 0;
  writeStatus("alpha", 8791, false);
  const refreshed = buildGatewayDiagnosticsWorkerSnapshot(input);
  const updated = refreshed.diagnostics[1]!.gatewayStatus as typeof statuses[number];
  assert.equal(updated.napcatInstances[0]!.connected, false);
  assert.equal(statuses[1]!.napcatInstances[0]!.connected, true);
  assert.deepEqual(reads, [statusPath("alpha"), statusPath("beta"), statusPath("missing")]);
});
