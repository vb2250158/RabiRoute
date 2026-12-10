import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EffectScope } from "@rabiroute/plugin-sdk";
import { PublicationScope } from "@rabiroute/plugin-sdk/publication";
import { register } from "tsx/esm/api";

const unregisterTypeScript = register();
let canonicalManagerPluginFixture;
try {
  ({ canonicalManagerPluginFixture } = await import("../../../../src/manager/canonicalManagerPlugin.fixture.ts"));
} finally {
  await unregisterTypeScript();
}

const here = new URL("./", import.meta.url);
const root = new URL("../../../../", here);
const read = relative => fs.readFile(new URL(relative, root), "utf8");

test("wearable sync scripts keep their UTF-8 identity under Windows PowerShell 5.1", { skip: process.platform !== "win32" }, async () => {
  const powershell = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  const parser = [
    "$tokens = $null",
    "$errors = $null",
    "[System.Management.Automation.Language.Parser]::ParseFile($env:RABIROUTE_PARSE_PATH, [ref]$tokens, [ref]$errors) | Out-Null",
    "if ($errors.Count -gt 0) { $errors | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }"
  ].join("; ");
  for (const relative of [
    "apps/rabi-mobile/android/scripts/Sync-MiHealthWearableToRabiLink.ps1",
    "src/plugins/io.rabiroute.manager.wearable-companion/resources/Sync-MiHealthWearableToRabiLink.ps1"
  ]) {
    const scriptUrl = new URL(relative, root);
    const bytes = await fs.readFile(scriptUrl);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${relative} must retain a UTF-8 BOM for Windows PowerShell 5.1`);
    const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", parser], {
      encoding: "utf8",
      env: { ...process.env, RABIROUTE_PARSE_PATH: fileURLToPath(scriptUrl) }
    });
    assert.equal(result.status, 0, `${relative}\n${result.stderr || result.stdout}`);
  }
});

test("legacy apps entry points cannot create a second lifecycle", async () => {
  const [install, start, resolve, sync, manifestText, manager, workerService, packageStart, controlPlane] = await Promise.all([
    read("apps/rabi-mobile/android/scripts/Install-RabiLinkWearableCompanionTask.ps1"),
    read("apps/rabi-mobile/android/scripts/Start-RabiLinkWearableCompanion.ps1"),
    read("apps/rabi-mobile/android/scripts/Resolve-RabiRouteHostManagerUrl.ps1"),
    read("apps/rabi-mobile/android/scripts/Sync-MiHealthWearableToRabiLink.ps1"),
    read("src/plugins/io.rabiroute.manager.wearable-companion/rabi.plugin.json"),
    read("src/plugins/io.rabiroute.manager.wearable-companion/manager.mjs"),
    read("src/plugins/io.rabiroute.manager.wearable-companion/src/manager/wearableCompanionWorkerService.ts"),
    read("src/plugins/io.rabiroute.manager.wearable-companion/resources/Start-RabiLinkWearableCompanion.ps1"),
    read("src/manager/controlPlaneRoutes.ts")
  ]);
  const production = [install, start, resolve, sync, manager, workerService, packageStart].join("\n");
  assert.doesNotMatch(install, /\b(?:Register|New|Start|Stop|Unregister)-ScheduledTask\b/i);
  assert.doesNotMatch(production, /879[0-9]/);
  assert.doesNotMatch(production, /GATEWAY_MANAGER_URL|RABIROUTE_MANAGER_URL/);
  assert.match(install, /never registers, starts, stops, or removes a scheduled task/);
  assert.match(start, /WorkerStarted = \$false/);
  assert.match(resolve, /--command", "status", "--json"/);
  assert.match(resolve, /DriveType/);
  assert.match(resolve, /mapped network drive/);
  assert.match(resolve, /x-rabiroute-expected-application-generation-id/);
  assert.match(resolve, /x-rabiroute-expected-manager-instance-id/);
  assert.match(sync, /-Headers \$Target\.Headers/);
  assert.match(packageStart, /\[Parameter\(Mandatory\)\]\[string\]\$ApplicationGenerationId/);
  assert.match(packageStart, /\[Parameter\(Mandatory\)\]\[string\]\$ManagerInstanceId/);
  assert.doesNotMatch(packageStart, /exit 20\b/);
  assert.match(packageStart, /Write-CompanionState -Status "degraded"/);
  assert.match(packageStart, /\$nextDelaySeconds = \[Math\]::Max\(60, \$retry\)/);
  assert.match(packageStart, /Start-Sleep -Seconds \$nextDelaySeconds/);

  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.entries.manager.execution, "in_process");
  assert.ok(manifest.requires.includes("host.manager.wearable-companion@2"));
  assert.doesNotMatch(manager, /node:child_process|\bspawn\s*\(/);
  assert.doesNotMatch(manager, /from ["']node:/);
  assert.match(workerService, /this\.leases\.launch\(/);
  assert.match(workerService, /detached: false/);
  assert.match(workerService, /MAX_RETRY_ATTEMPTS = 3/);
  assert.match(workerService, /RETRY_WINDOW_MS = 10 \* 60_000/);
  assert.match(controlPlane, /hostOwned: Boolean\(managerHostIdentity\)/);
  assert.match(controlPlane, /startupReady: wearableCompanionStartupReady/);
  const readyPublishedAt = controlPlane.indexOf("console.log(managerReadyLine({");
  const workerReleasedAt = controlPlane.indexOf("resolveWearableCompanionStartup();");
  assert.ok(readyPublishedAt >= 0, "Host READY must be published");
  assert.ok(workerReleasedAt > readyPublishedAt, "wearable worker must be released only after Host READY publication");
});

async function pluginContext(workerService) {
  let failed;
  const effects = new EffectScope();
  const publication = new PublicationScope(effects);
  const provided = new Map();
  const runtimeIdentity = Object.freeze({
    managerBaseUrl: "http://127.0.0.1:13486",
    applicationGenerationId: "app-generation-7", managerInstanceId: "manager-instance-4",
    runtimeRoot: "C:\\RabiRoute", stateRoot: "C:\\RabiRoute\\data\\wearable-companion",
    logRoot: "C:\\RabiRoute\\logs\\wearable-companion", pwshPath: "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
  });
  const startupReady = Promise.resolve();
  // This lifecycle unit exercises the actual entry while controlling its owned worker runtime.
  // The shared Host service supplies ports, not an implementation factory.
  const fixture = await canonicalManagerPluginFixture("wearable-companion", undefined, {
    createWearableCompanionRuntimeIdentity(input) { assert.equal(input, runtimeIdentity); return input; },
    WearableCompanionWorkerService: class {
      constructor(runtime, leases, options) {
        assert.equal(runtime, runtimeIdentity); assert.equal(leases, workerService); assert.equal(options.startupReady, startupReady);
        return workerService;
      }
    }
  });
  const context = {
    identity: Object.freeze({
      applicationGenerationId: "app-generation-7",
      managerInstanceId: "manager-instance-4",
      activationId: "activation-3",
      instanceId: "manager:wearable-companion",
      pluginId: "io.rabiroute.manager.wearable-companion",
      version: fixture.manifest.version,
      revision: "revision-2",
      host: "manager"
    }),
    config: { enabled: true, roleId: "YeYu", serial: "" },
    services: {
      require(capability) {
        if (capability === "host.manager.wearable-companion-runtime@1") return Object.freeze({ ...fixture.ports, input: runtimeIdentity });
        if (capability === "host.manager.wearable-companion@2") return Object.freeze({ leases: workerService, startupReady });
        throw new Error(`unexpected capability ${capability}`);
      },
      provide(capability, service) { provided.set(capability, service); }
    },
    lifecycle: { signal: effects.signal(), fail(error) { failed = error; } },
    effects,
    publication
  };
  return { context, effects, publication, provided, activate: fixture.module.activate, failed: () => failed };
}

test("plugin effect adopts disposer and forwards worker failure", async () => {
  let disposed = false;
  let launches = 0;
  let disposeCalls = 0;
  let failWorker;
  let releasePrevious;
  let finishDisposal;
  const previousRetirement = new Promise(resolve => { releasePrevious = resolve; });
  const closed = new Promise(resolve => { finishDisposal = resolve; });
  const failure = new Promise(resolve => { failWorker = resolve; });
  const observed = await pluginContext({
    launch(identity, resourceRoot, config) {
      launches++;
      assert.equal(identity, observed.context.identity);
      assert.equal(identity.activationId, "activation-3");
      assert.match(resourceRoot, /resources\/?$/);
      assert.deepEqual(config, { enabled: true, roleId: "YeYu", serial: "" });
      return { state: "managed", failure, async dispose() {
        disposeCalls++;
        assert.equal(observed.context.lifecycle.signal.aborted, true);
        await closed;
        disposed = true;
      } };
    }
  });
  let starting;
  try {
    await observed.activate(observed.context);
    await observed.effects.commit();
    assert.equal(launches, 0, "candidate preparation must not start a worker");
    assert.deepEqual(observed.provided.get("manager.wearable-companion@1"), {
      instanceId: "manager:wearable-companion", state: "managed",
      applicationGenerationId: "app-generation-7", managerInstanceId: "manager-instance-4"
    });
    observed.publication.publish();
    observed.publication.seal()();
    assert.equal(launches, 0, "synchronous publication must not start worker I/O");
    starting = observed.publication.afterPublish(previousRetirement);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(launches, 0, "the published owner must still wait for its predecessor");
    releasePrevious();
    await starting;
    assert.equal(launches, 1);
    const error = new Error("worker tree failed");
    failWorker(error);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(observed.failed(), error);
    let retired = false;
    const retirement = observed.effects.dispose();
    assert.equal(observed.effects.dispose(), retirement);
    const joined = retirement.then(() => { retired = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(disposeCalls, 1);
    assert.equal(retired, false, "retirement must join actual worker closure");
    assert.equal(disposed, false);
    finishDisposal();
    await joined;
    assert.equal(disposed, true);
    assert.equal(disposeCalls, 1);
  } finally {
    const cleanup = observed.effects.dispose();
    releasePrevious(); finishDisposal(); failWorker(undefined);
    await starting?.catch(() => {});
    await cleanup;
  }
});
