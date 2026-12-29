import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import ts from "typescript";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertDeveloperLocksCompatible } from "./lib/developer-lock-compatibility.mjs";

import { createDeveloperCandidate } from "./new-rabiroute-developer-candidate.mjs";

test("Developer readiness resolves an omitted CIM path with limited query access", { skip: process.platform !== "win32" }, () => {
  const source = fileURLToPath(new URL("./Invoke-RabiRouteDeveloperApply.ps1", import.meta.url)).replaceAll("'", "''");
  const command = [
    "$ErrorActionPreference='Stop'",
    "$tokens=$null; $errors=$null",
    "$ast=[System.Management.Automation.Language.Parser]::ParseFile('" + source + "',[ref]$tokens,[ref]$errors)",
    "if($errors.Count){throw 'PowerShell parse failed'}",
    "$fn=$ast.Find({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Get-ProcessExecutablePath'},$true)",
    "Invoke-Expression $fn.Extent.Text",
    "$image=Get-ProcessExecutablePath ([pscustomobject]@{ProcessId=$PID;ExecutablePath=$null})",
    "if(-not $image -or -not (Test-Path -LiteralPath $image -PathType Leaf)){throw 'Limited process query failed'}",
    "if(Get-ProcessExecutablePath ([pscustomobject]@{ProcessId=[uint32]::MaxValue;ExecutablePath=$null})){throw 'Missing process became verified'}",
    "if((Get-ProcessExecutablePath ([pscustomobject]@{ProcessId=0;ExecutablePath='known-path'})) -ne 'known-path'){throw 'CIM path precedence changed'}"
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  assert.equal(result.status, 0, result.stderr || String(result.error || ""));
});

function write(root, relative, content) {
  const target = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

test("Developer activation preserves the exact running candidate but still switches a different loaded payload", { skip: process.platform !== "win32" }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-developer-readback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const releaseId = "1.0.0-aaaaaaaaaaaa";
  const candidate = path.join(root, "versions", releaseId);
  const manifest = { schemaVersion: 1, appId: "io.rabiroute.windows", releaseId, payloadSha256: "a".repeat(64),
    files: [{ path: "RabiRouteHost.Core.dll", sha256: "a".repeat(64) }] };
  const pointer = JSON.stringify({ ...manifest, versionPath: `versions/${releaseId}` });
  write(root, "current.json", pointer);
  write(root, "RabiRouteHost.exe", "fixture, never executed");
  write(candidate, "release-manifest.json", JSON.stringify(manifest));
  const source = fs.readFileSync(new URL("./Invoke-RabiRouteDeveloperApply.ps1", import.meta.url), "utf8");
  const main = '$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)';
  assert.ok(source.includes(main));
  const stubs = `
function Get-HostStatus($HostExe) {
    [pscustomobject]@{ ExitCode = 0; Response = [pscustomobject]@{
        ok = $true; state = $env:RABI_FIXTURE_STATE; applicationGenerationId = "generation-a";
        managerInstanceId = "manager-a"; managerBaseUrl = "http://127.0.0.1:9000"; managerPid = 11; trayPid = 12
    } }
}
function Wait-Ready($HostExe, $CurrentPath, $ExpectedReleaseId, $TimeoutSeconds) {
    if ($env:RABI_FIXTURE_SCENARIO -eq "rollback" -and $ExpectedReleaseId -eq "1.0.1-bbbbbbbbbbbb") {
        throw "fixture rejected candidate"
    }
    $status = (Get-HostStatus $HostExe).Response
    $packageRoot = $CandidateRoot
    if ($env:RABI_FIXTURE_SCENARIO -eq "different") { $packageRoot += "-different" }
    if ($env:RABI_FIXTURE_SCENARIO -eq "concurrent") { $status.applicationGenerationId = "generation-b" }
    $commandLine = 'node "{0}" --flag' -f (Join-Path $packageRoot "dist\\manager.js")
    if ($env:RABI_FIXTURE_SCENARIO -eq "elevated") {
        $status | Add-Member -NotePropertyName applicationReleaseId -NotePropertyValue $ExpectedReleaseId
        $commandLine = ""
    }
    if ($env:RABI_FIXTURE_SCENARIO -eq "different-id") {
        $status | Add-Member -NotePropertyName applicationReleaseId -NotePropertyValue "different-release"
    }
    [pscustomobject]@{ Status = $status; HostPid = 10; ManagerCommandLine = $commandLine }
}
function Stop-HostGeneration($HostExe, $Status) {
    if ($env:RABI_FIXTURE_SCENARIO -notin @("switch", "rollback")) { throw "fixture reached fenced apply" }
}
function Start-Process($FilePath, $WorkingDirectory, $WindowStyle) {
    if ($env:RABI_FIXTURE_SCENARIO -notin @("switch", "rollback")) { throw "unexpected fixture launch" }
}
`;
  const fixture = path.join(root, "apply-fixture.ps1");
  fs.writeFileSync(fixture, source.replace(main, stubs + main));
  const run = (scenario, state = "healthy", target = candidate, preview = false) => spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fixture,
    "-CandidateRoot", target, "-InstallRoot", root, ...(preview ? ["-Preview"] : []),
  ], { env: { ...process.env, RABI_FIXTURE_SCENARIO: scenario, RABI_FIXTURE_STATE: state }, encoding: "utf8", windowsHide: true, timeout: 20000 });
  for (const scenario of ["same", "elevated"]) {
    const same = run(scenario, "degraded");
    assert.equal(same.status, 0, same.stderr);
    const receipt = JSON.parse(same.stdout);
    assert.equal(receipt.changed, false);
    assert.equal(receipt.applicationGenerationId, "generation-a");
    assert.equal(receipt.managerPid, 11);
  }
  const nextReleaseId = "1.0.1-bbbbbbbbbbbb";
  const nextCandidate = path.join(root, "versions", nextReleaseId);
  write(nextCandidate, "release-manifest.json", JSON.stringify({ ...manifest, releaseId: nextReleaseId, payloadSha256: "b".repeat(64),
    files: [...manifest.files, { path: "dist/web-patches/pointer.json", sha256: "b".repeat(64) }] }));
  const preview = run("different", "healthy", nextCandidate, true);
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.action, "full-generation-switch");
  assert.equal(plan.switchPlan.managerPid, 11);
  assert.equal(plan.switchPlan.baselineReleaseId, releaseId);
  assert.equal(plan.switchPlan.reason, "candidate-differs-from-current-pointer");
  assert.equal(plan.switchPlan.hostCoreChanged, false);
  assert.deepEqual(plan.switchPlan.changedComponents, [{ owner: "web", changedFiles: 1 }]);
  assert.equal(fs.readFileSync(path.join(root, "current.json"), "utf8"), pointer);
  for (const [scenario, state] of [["different", "healthy"], ["different-id", "healthy"], ["same", "stopped"]]) {
    const result = run(scenario, state);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /fixture reached fenced apply/);
  }
  const concurrent = run("concurrent");
  assert.notEqual(concurrent.status, 0);
  assert.match(concurrent.stderr, /generation changed during readback/);
  assert.equal(fs.readFileSync(path.join(root, "current.json"), "utf8"), pointer);

  const pointerFile = path.join(root, "current.json");
  const invalid = JSON.stringify({ ...JSON.parse(pointer), componentsInstalled: ["core"] });
  fs.writeFileSync(pointerFile, invalid);
  const rejected = run("different", "healthy", nextCandidate);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Recorded component selection is invalid/);
  assert.equal(fs.readFileSync(pointerFile, "utf8"), invalid);
  for (const selection of [{}, { componentsInstalled: "core,desktop,agent-codex" }]) {
    const previous = JSON.stringify({ ...JSON.parse(pointer), ...selection });
    fs.writeFileSync(pointerFile, previous);
    const rollback = run("rollback", "healthy", nextCandidate);
    assert.notEqual(rollback.status, 0);
    assert.match(rollback.stderr, /fixture rejected candidate/);
    assert.equal(fs.readFileSync(pointerFile, "utf8"), previous);
    const switched = run("switch", "healthy", nextCandidate);
    assert.equal(switched.status, 0, switched.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(pointerFile, "utf8")), {
      schemaVersion: 1, appId: manifest.appId, releaseId: nextReleaseId,
      versionPath: `versions/${nextReleaseId}`, payloadSha256: "b".repeat(64), ...selection
    });
  }
});

// Use the Windows delivery list as an independent check on the Developer overlay.
const windowsMcpFiles = Array.from(
  fs.readFileSync(new URL("./build-windows-release.ps1", import.meta.url), "utf8").matchAll(/^\s*"(apps\/rabi-mcp\/[^"]+)"/gm),
  match => match[1]
);
const knowledgeRuntimeFiles = [
  "packages/rabi-knowledge-contract/schema.mjs",
  "packages/rabi-knowledge-contract/tools.mjs",
  "packages/rabi-knowledge-contract/receipt.mjs",
  "packages/rabi-api-contract/request.mjs",
  "packages/assistant-runtime/src/visual-canvas.js",
  "packages/rabilink-agent-contract/profile.mjs",
  "packages/rabilink-agent-contract/state.mjs",
  "packages/rabilink-agent-contract/persona.mjs",
  ...windowsMcpFiles
];
const homeAssistantRuntimeFiles = [
  'scripts/windows/home-assistant/Install-HomeAssistantOs.ps1',
  'scripts/windows/home-assistant/HomeAssistantOsAuthorization.ps1'
];
const windowsSetupFiles = [
  'scripts/Install-RabiRouteReleaseTransaction.ps1',
  'scripts/windows-release-components.json',
  'scripts/windows-release-component-selection.ps1',
  'scripts/Uninstall-RabiRouteReleaseTransaction.ps1',
  'scripts/Stop-RabiRouteHostFenced.ps1',
  'scripts/Stop-LegacyRabiRouteRuntime.ps1',
  'scripts/Migrate-LegacyWearableHealthTask.ps1',
  'scripts/Configure-WindowsAutostart.ps1',
];
const developerToolingFiles = [
  'scripts/build-windows-release.ps1',
  'scripts/create-windows-release-manifest.mjs',
  'scripts/create-windows-release-manifest.test.mjs',
  'scripts/build-packaged-web-release.mjs',
  'scripts/build-packaged-web-release.test.mjs',
  'scripts/audit-rabi-mobile-endpoint.mjs',
  'scripts/bump-plugin-version.mjs',
  'scripts/developer-channel.test.mjs',
  'scripts/windows-desktop-contract.test.mjs',
  'scripts/windows-release-transaction.test.mjs',
  'scripts/audit-rabi-mobile-endpoint.test.mjs',
  'scripts/plugin-source-release.test.mjs',
  'scripts/rabilink-relay-outbox-retention.test.mjs',
  'scripts/runtime-package-closure.test.mjs',
  'scripts/rabilink-relay-agent-workspaces.test.mjs',
  'scripts/source-patch-fences.test.mjs',
];
const developerMaintenanceFiles = [...windowsSetupFiles, ...developerToolingFiles, 'scripts/connect-chatgpt-plan.mjs', 'packages/desktop-voice-service/src/windows-secrets.mjs', 'scripts/update-lan-agent-nodes.mjs', 'scripts/restore-lan-agent-nodes.mjs', 'scripts/deploy-rabilink-relay-windows.ps1', 'scripts/automatic-update-worker.mjs', 'scripts/new-rabiroute-developer-candidate.mjs', 'scripts/lib/rabilink-relay-runtime-paths.ps1', 'scripts/lib/rabilink-relay-runtime-paths.json', 'scripts/Invoke-RabiRouteDeveloperApply.ps1', 'scripts/Publish-RabiRouteDeveloperCandidate.ps1', ...homeAssistantRuntimeFiles];
function writeKnowledgeRuntime(build) {
  for (const relative of developerMaintenanceFiles) {
    write(build, relative, fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8'));
  }
  write(build, "packages/rabi-companion/presets.json", '{"version":1,"presets":[]}');
  write(build, "packages/rabi-companion/scene-rules.json", '{"schemaVersion":1,"rules":[]}');
  for (const relative of knowledgeRuntimeFiles) {
    write(build, relative, fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8"));
  }
  const relayManifest = fs.readFileSync(new URL('./rabilink-relay-runtime-files.json', import.meta.url), 'utf8');
  write(build, 'scripts/rabilink-relay-runtime-files.json', relayManifest);
  for (const relative of JSON.parse(relayManifest)) {
    write(build, relative, fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8'));
  }
}

test("developer candidate overlays only built runtime layers and leaves the immutable base unchanged", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-developer-candidate-"));
  const base = path.join(root, "base");
  const build = path.join(root, "build");
  const tray = path.join(root, "tray");
  const host = path.join(root, "host");
  const versions = path.join(root, "versions");
  try {
    write(base, "dist/manager.js", "old manager\n");
    write(base, "ribiwebgui/dist/index.html", "old web\n");
    write(base, "desktop-runtime/main.py", "old tray\n");
    write(base, "desktop-runtime/rabiroute_tray/tray_app.py", "old tray module\n");
    write(base, "RabiRouteHost.Core.dll", "old core\n");
    write(base, "assets/default-persona-plan-workflow.json", "old workflow\n");
    write(base, "docs/rabi-agent-interfaces.md", "old contract\n");
    write(base, "plugins/builtin/test/manager.mjs", "old plugin\n");
    write(base, "plugins/builtin/retired/manager.mjs", "retired plugin\n");
    write(base, "skills/retired/SKILL.md", "retired skill\n");
    write(base, "source-patches/retired.json", "retired catalog\n");
    write(base, "node.exe", "node\n");
    write(base, "src/plugins/rabi-speech/requirements.txt", "same dependencies\n");
    write(build, "src/plugins/rabi-speech/requirements.txt", "same dependencies\n");
    write(base, "src/plugins/rabi-speech/rabispeech/all_day_capture.py", "old capture\n");
    write(build, "src/plugins/rabi-speech/rabispeech/all_day_capture.py", "new capture\n");
    write(build, "src/plugins/rabi-speech/scripts/start.ps1", "new launcher\n");
    write(build, "plugin-adapters/rabi-speech/config.json", "private excluded\n");
    write(base, "package.json", '{"scripts":{"build":"old"}}');
    write(build, "package.json", '{"scripts":{"build":"current"}}');
    write(base, "package-lock.json", '{"version":"0.3.0","lockfileVersion":3,"packages":{"":{"version":"0.3.0"}}}');
    write(build, "package-lock.json", '{"version":"0.3.1","lockfileVersion":3,"packages":{"":{"version":"0.3.1"}}}');
    write(base, "node_modules/dep/index.js", "dependency\n");
    write(base, "release-manifest.json", "old manifest\n");
    write(base, "apps/rabi-mcp/lib/knowledge-tools.mjs", "throw new Error('retired MCP owner');\n");
    write(base, "apps/rabi-mcp/lib/knowledge-receipt.mjs", "throw new Error('retired receipt owner');\n");
    assert.ok(windowsMcpFiles.includes("apps/rabi-mcp/lib/computer-handoff.mjs"));
    write(base, "apps/rabi-mcp/package.json", '{"version":"0.0.1"}');
    write(base, "apps/rabi-mcp/lib/computer-handoff.mjs", "throw new Error('old card');\n");
    write(base, "packages/rabi-knowledge-contract/tools.mjs", "throw new Error('retired shared owner');\n");
    write(base, 'scripts/rabilink-relay-server.mjs', "throw new Error('retired Relay entry');\n");
    write(base, 'scripts/rabilink-knowledge-grant.mjs', 'retired grant owner\n');
    write(base, 'scripts/rabilink-knowledge-grant-ui.mjs', 'retired grant editor\n');
    write(base, 'scripts/local-maintenance.ps1', 'keep local maintenance\n');
    for (const relative of ['scripts/connect-chatgpt-plan.mjs', 'packages/desktop-voice-service/src/windows-secrets.mjs', 'scripts/update-lan-agent-nodes.mjs', 'scripts/restore-lan-agent-nodes.mjs', 'scripts/deploy-rabilink-relay-windows.ps1']) write(base, relative, 'obsolete maintenance input');
    write(base, 'scripts/new-rabiroute-developer-candidate.mjs', 'obsolete candidate validator\n');
    write(base, 'scripts/lib/rabilink-relay-runtime-paths.ps1', 'obsolete path helper\n');
    write(base, 'scripts/lib/rabilink-relay-runtime-paths.json', 'obsolete path rules\n');
    write(base, 'scripts/Invoke-RabiRouteDeveloperApply.ps1', 'obsolete activation budget\n');
    write(base, 'scripts/automatic-update-worker.mjs', 'obsolete compiler worker\n');
    write(base, 'scripts/Publish-RabiRouteDeveloperCandidate.ps1', 'obsolete publisher budget\n');
    for (const relative of [...windowsSetupFiles, ...developerToolingFiles, ...homeAssistantRuntimeFiles]) {
      write(base, relative, 'obsolete Windows Host resource\n');
    }
    const wsSource = new URL('../node_modules/ws', import.meta.url);
    const wsTarget = path.join(base, 'node_modules/ws');
    fs.cpSync(wsSource, wsTarget, { recursive: true, dereference: true });
    assert.equal(fs.lstatSync(wsTarget).isSymbolicLink(), false);
    assert.deepEqual(fs.readFileSync(path.join(wsTarget, 'package.json')), fs.readFileSync(new URL('package.json', `${wsSource.href}/`)));
    writeKnowledgeRuntime(build);
    write(build, "dist/manager.js", "new manager\n");
    write(build, "dist/plugins/profiles/desktop.json", JSON.stringify({ instances: [{ package: "example.runtime", version: "1", enabled: true }] }));
    write(build, "dist/plugins/packages/example.runtime/1/rabi.plugin.json", JSON.stringify({ id: "example.runtime", version: "1", entries: { manager: { module: "./manager.mjs" } } }));
    write(build, "dist/plugins/packages/example.runtime/1/manager.mjs", "export {};\n");
    write(build, "ribiwebgui/dist/index.html", "new web\n");
    write(build, "dist/web-patches/latest.json", "source checkout only\n");
    write(build, "assets/default-persona-plan-workflow.json", "new workflow\n");
    write(build, "docs/rabi-agent-interfaces.md", "new contract\n");
    write(build, "plugins/builtin/test/manager.mjs", "new plugin\n");
    write(build, "skills/rabi-knowledge-search/SKILL.md", "new knowledge search contract\n");
    write(build, "skills/source-hot-patch-development/SKILL.md", "new source patch contract\n");
    write(build, "source-patches/modules.json", '{"modules":[]}\n');
    const installGuides = ["INSTALL.md", "INSTALL_en.md"];
    const releaseGuides = ["README.md", "README_zh.md", ...installGuides, "版本更新日志.md", "版本更新日志_en.md"];
    for (const name of releaseGuides) {
      write(base, name, "old release guide\n");
      write(build, name, "current " + name + "\n");
    }
    write(tray, "main.py", "new tray\n");
    write(tray, "rabiroute_tray/tray_app.py", "new tray module\n");
    const trayCache = "rabiroute_tray/__pycache__/tray_app.cpython-310.pyc";
    write(tray, trayCache, "bytecode generated after startup\n");
    write(host, "RabiRouteHost.Core.dll", "new core\n");
    for (const filename of ["package.json", "rabi-agent.mjs", "README.md", "README_en.md", "lib/client.mjs", "runtime/management.mjs", "dist/agent-hooks/hook.mjs", "terminal/posix-host.mjs", "terminal/host.ps1", "desktop/tray.ps1", "desktop/computer.ps1"]) {
      write(build, `apps/rabi-agent/${filename}`, "fixture connector asset\n");
    }
    const agentRootFiles = ["apps/rabi-agent/package-lock.json", "apps/rabi-agent/rabi-cli.mjs", "apps/rabi-agent/recover-release.mjs"];
    for (const relative of agentRootFiles) write(base, relative, "obsolete Agent input\n");
    write(build, "apps/rabi-agent/local-only.mjs", "untracked fixture excluded\n");
    write(build, "apps/rabi-agent/data/route/private.json", "private fixture excluded\n");

    write(base, "src/plugins/rabi-speech/runtime/RabiSpeech.exe", "native host\n");
    write(base, "src/plugins/sample/removed.ts", "obsolete\n");
    write(build, "src/plugins/sample/main.ts", "new module\n");
    write(build, "src/plugins/sample/main.test.ts", "test only\n");
    write(build, "src/plugins/sample/untracked.ts", "local only\n");
    const trackedManifest = path.join(root, "tracked.json");
    const files = [
      "src/plugins/sample/main.ts", "src/plugins/sample/main.test.ts",
      "src/plugins/rabi-speech/requirements.txt", "src/plugins/rabi-speech/scripts/start.ps1",
      "src/plugins/rabi-speech/rabispeech/all_day_capture.py"
    ].map(relative => ({ path: relative, sha256: createHash("sha256").update(fs.readFileSync(path.join(build, relative))).digest("hex") }));
    fs.writeFileSync(trackedManifest, JSON.stringify({ version: 1, files }));
    const replaced = ["dist", "ribiwebgui/dist", "assets", "packages/rabi-companion", "docs", "plugins", "skills",
      "source-patches", "desktop-runtime", "src/plugins", "apps/rabi-agent"];
    for (const tree of replaced) write(base, tree + "/obsolete.bin", "skip\n");
    write(base, "apps/rabi-agent-tools/keep.txt", "keep\n");
    const visited = new Set();
    const copy = fs.cpSync;
    const walk = t.mock.method(fs, "cpSync", (source, target, options) => source !== base
      ? copy(source, target, options)
      : copy(source, target, { ...options, filter: (file, destination) => {
          visited.add(file);
          return options.filter?.(file, destination) ?? true;
        } }));
    const result = createDeveloperCandidate({
      trackedManifest,
      baseRoot: base,
      buildRoot: build,
      traySourceRoot: tray,
      hostCoreRoot: host,
      versionsRoot: versions,
      packageVersion: "0.2.2-dev.20260901T120000Z"
    });
    walk.mock.restore();
    assert.equal(fs.existsSync(path.join(result.packageRoot, "dist/web-patches/latest.json")), false);
    assert.ok(fs.existsSync(path.join(build, "dist/web-patches/latest.json")));
    const staleArchive = path.join(base, "ribiwebgui/web-release.zip");
    fs.writeFileSync(staleArchive, "previous web");
    try {
      assert.throws(() => createDeveloperCandidate({
        baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, trackedManifest,
        packageVersion: "0.2.2-dev.missing-catalog",
      }), /webPatchCatalog\.js/);
      assert.equal(fs.readFileSync(staleArchive, "utf8"), "previous web");
    } finally { fs.unlinkSync(staleArchive); }
    assert.ok(visited.has(path.join(base, "apps/rabi-agent-tools/keep.txt")));
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "apps/rabi-agent-tools/keep.txt"), "utf8"), "keep\n");
    for (const tree of replaced) assert.ok(!visited.has(path.join(base, tree, "obsolete.bin")), tree);

    assert.equal(fs.readFileSync(path.join(result.packageRoot, "src/plugins/sample/main.ts"), "utf8"), "new module\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "src/plugins/rabi-speech/runtime/RabiSpeech.exe"), "utf8"), "native host\n");
    assert.deepEqual(fs.readdirSync(path.join(result.packageRoot, "src/plugins/sample")), ["main.ts"]);
    assert.equal(fs.readFileSync(path.join(base, "src/plugins/sample/removed.ts"), "utf8"), "obsolete\n");
    const frozen = { trackedManifest, baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.source" };
    fs.writeFileSync(trackedManifest, JSON.stringify({ version: 1, files: [...files, { ...files[0], path: "src/plugins/sample/../escaped.ts" }] }));
    assert.throws(() => createDeveloperCandidate(frozen), /Invalid or duplicate tracked plugin source/);
    fs.writeFileSync(trackedManifest, JSON.stringify({ version: 1, files: [...files, files[0]] }));
    assert.throws(() => createDeveloperCandidate(frozen), /Invalid or duplicate tracked plugin source/);
    fs.writeFileSync(trackedManifest, JSON.stringify({ version: 1, files: [{ ...files[0], sha256: "0".repeat(64) }] }));
    assert.throws(() => createDeveloperCandidate(frozen), /Tracked plugin source hash mismatch/);
    assert.equal(fs.existsSync(path.join(tray, trayCache)), true);
    assert.equal(fs.existsSync(path.join(result.packageRoot, "desktop-runtime", trayCache)), false);
    assert.ok(!result.manifest.files.some(entry => entry.path === `desktop-runtime/${trayCache}`));
    assert.ok(result.manifest.files.some(entry => entry.path === "desktop-runtime/rabiroute_tray/tray_app.py"));
    assert.equal(fs.existsSync(path.join(result.packageRoot, "apps/rabi-agent/data")), false);
    assert.equal(fs.existsSync(path.join(result.packageRoot, "apps/rabi-agent/local-only.mjs")), false);
    for (const relative of agentRootFiles) assert.equal(fs.existsSync(path.join(result.packageRoot, relative)), false);
    for (const relative of ["terminal/posix-host.mjs", "terminal/host.ps1", "desktop/tray.ps1", "desktop/computer.ps1"]) {
      assert.equal(fs.readFileSync(path.join(result.packageRoot, "apps/rabi-agent", relative), "utf8"), "fixture connector asset\n");
      assert.ok(result.manifest.files.some(entry => entry.path === `apps/rabi-agent/${relative}`));
    }
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "packages/rabi-companion/presets.json"), "utf8"), fs.readFileSync(path.join(build, "packages/rabi-companion/presets.json"), "utf8"));
    assert.ok(result.manifest.files.some(entry => entry.path === "packages/rabi-companion/presets.json"));
    assert.ok(result.manifest.files.some(entry => entry.path === "packages/rabi-companion/scene-rules.json"));
    for (const relative of knowledgeRuntimeFiles) {
      assert.equal(fs.readFileSync(path.join(result.packageRoot, relative), "utf8"), fs.readFileSync(path.join(build, relative), "utf8"));
      assert.ok(result.manifest.files.some(entry => entry.path === relative));
    }
    assert.equal(fs.readFileSync(path.join(base, "apps/rabi-mcp/lib/knowledge-tools.mjs"), "utf8"), "throw new Error('retired MCP owner');\n");
    assert.equal(fs.readFileSync(path.join(base, "apps/rabi-mcp/lib/computer-handoff.mjs"), "utf8"), "throw new Error('old card');\n");
    const wrapperUrl = pathToFileURL(path.join(result.packageRoot, "apps/rabi-mcp/lib/knowledge-tools.mjs")).href;
    const imported = spawnSync(process.execPath, ["--input-type=module", "--eval", `const module = await import(${JSON.stringify(wrapperUrl)}); const tools = module.createKnowledgeTools({client:{invoke:async()=>({})},allowedRoles:['fixture'],allowWrites:true}); if(tools.list().length!==10) throw new Error('Incomplete shared tool catalog');`], { encoding: "utf8" });
    assert.equal(imported.status, 0, imported.stderr || imported.stdout);
    for (const relative of JSON.parse(fs.readFileSync(path.join(build, 'scripts/rabilink-relay-runtime-files.json'), 'utf8'))) {
      assert.equal(fs.readFileSync(path.join(result.packageRoot, relative), 'utf8'), fs.readFileSync(path.join(build, relative), 'utf8'));
      assert.ok(result.manifest.files.some(entry => entry.path === relative));
    }
    for (const name of ['rabilink-knowledge-grant.mjs', 'rabilink-knowledge-grant-ui.mjs']) {
      assert.equal(fs.existsSync(path.join(result.packageRoot, 'scripts', name)), false);
      assert.equal(fs.existsSync(path.join(base, 'scripts', name)), true);
    }
    assert.equal(fs.readFileSync(path.join(result.packageRoot, 'scripts/local-maintenance.ps1'), 'utf8'), 'keep local maintenance\n');
    for (const relative of developerMaintenanceFiles) {
      assert.equal(fs.readFileSync(path.join(result.packageRoot, relative), 'utf8'), fs.readFileSync(path.join(build, relative), 'utf8'));
      assert.ok(result.manifest.files.some(entry => entry.path === relative));
      assert.match(fs.readFileSync(path.join(base, relative), 'utf8'), /obsolete/);
    }
    const relayUrl = pathToFileURL(path.join(result.packageRoot, 'scripts/rabilink-relay-server.mjs')).href;
    const relayImported = spawnSync(process.execPath, ['--input-type=module', '--eval', `await import(${JSON.stringify(relayUrl)}); process.exit(0);`], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', RABILINK_RELAY_DATA_DIR: path.join(root, 'relay-import-data') },
      cwd: result.packageRoot
    });
    assert.equal(relayImported.status, 0, relayImported.stderr || relayImported.stdout);
    const baseWithoutMcp = path.join(root, "base-without-mcp");
    fs.cpSync(base, baseWithoutMcp, { recursive: true });
    fs.rmSync(path.join(baseWithoutMcp, "apps/rabi-mcp"), { recursive: true });
    fs.rmSync(path.join(baseWithoutMcp, "packages/rabi-knowledge-contract"), { recursive: true });
    for (const relative of [...windowsSetupFiles, ...installGuides]) fs.unlinkSync(path.join(baseWithoutMcp, relative));
    for (const relative of agentRootFiles) write(build, relative, "current " + relative + "\r\n");
    const preflight = "scripts/check-source-patch-upgrade.mjs";
    const service = "dist/manager/sourcePatchService.js", catalog = "dist/source-patches/catalog.json";
    const patchInputs = [preflight, service, catalog];
    assert.ok(!result.manifest.files.some(entry => patchInputs.includes(entry.path)), "legacy inputs can omit source patches");
    for (const file of patchInputs) write(baseWithoutMcp, file, "obsolete preflight");
    write(build, preflight, fs.readFileSync(new URL("../" + preflight, import.meta.url)));
    write(build, service, "exports.ManagerSourcePatchService = class { static checkMissingCatalogPointer() {} };");
    const moduleId = "manager.plugin-catalog";
    write(build, catalog, JSON.stringify({ schemaVersion: 1, modules: [{ id: moduleId, sha256: "a".repeat(64), contract: {} }] }));
    const overlay = { baseRoot: baseWithoutMcp, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.base-without-mcp" };
    for (const file of patchInputs) {
      const input = path.join(build, file), bytes = fs.readFileSync(input);
      fs.unlinkSync(input);
      try {
        assert.throws(() => createDeveloperCandidate(overlay), { message: "Developer candidate input is missing: " + file });
      } finally { fs.writeFileSync(input, bytes); }
      assert.equal(fs.readFileSync(path.join(baseWithoutMcp, file), "utf8"), "obsolete preflight");
    }
    const addedRuntime = createDeveloperCandidate(overlay);
    const { checkSourcePatchUpgrade } = await import(pathToFileURL(path.join(addedRuntime.packageRoot, preflight)).href);
    assert.deepEqual(await checkSourcePatchUpgrade(addedRuntime.packageRoot, path.join(root, "synthetic-state")),
      [{ moduleId, state: "fresh" }]);
    for (const relative of [...agentRootFiles, ...windowsSetupFiles, ...installGuides, ...patchInputs]) {
      const bytes = fs.readFileSync(path.join(build, relative));
      assert.deepEqual(fs.readFileSync(path.join(addedRuntime.packageRoot, relative)), bytes);
      assert.equal(addedRuntime.manifest.files.find(entry => entry.path === relative)?.sha256, createHash("sha256").update(bytes).digest("hex"));
    }
    for (const relative of knowledgeRuntimeFiles) assert.equal(fs.readFileSync(path.join(addedRuntime.packageRoot, relative), "utf8"), fs.readFileSync(path.join(build, relative), "utf8"));
    // Use the exact production declaration reader compiled as a fixture owner.
    const resourceSource = fs.readFileSync(new URL('../src/manager/webPluginModules.ts', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('webPluginModules.ts', resourceSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const selected = ast.statements.filter(node => ts.isFunctionDeclaration(node) && ['safeRelativePath', 'readPackagedWebResources'].includes(node.name?.text));
    assert.equal(selected.length, 2);
    const readerModule = "import {createHash} from 'node:crypto';import {readFileSync,statSync} from 'node:fs';import path from 'node:path';\n" + selected.map(node => node.getFullText(ast)).join('\n');
    write(build, 'dist/manager/webPluginModules.js', ts.transpileModule(readerModule, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText);
    const selfRoot = 'dist/plugins/packages/example.self/1.0.0', clientBytes = Buffer.from('export function activate() {}');
    write(build, selfRoot + '/rabi.plugin.json', JSON.stringify({ id: 'example.self', version: '1.0.0', entries: { web: { module: './web/client.mjs' } } }));
    write(build, selfRoot + '/web/client.mjs', clientBytes);
    const declaration = { schemaVersion: 1, kind: 'rabi-plugin-web', pluginId: 'example.self', version: '1.0.0', entry: 'client.mjs',
      backend: { pluginId: 'example.self', version: '1.0.0' }, runtime: { abi: 'rabi-web-runtime/1', imports: [] }, styles: [],
      files: [{ path: 'client.mjs', size: clientBytes.length, sha256: createHash('sha256').update(clientBytes).digest('hex'), contentType: 'text/javascript; charset=utf-8' }] };
    write(build, selfRoot + '/web/module.json', JSON.stringify(declaration));
    const selfOptions = { baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: '0.2.2-dev.self-web' };
    // A compiled overlay without new Agent or tracked plugin inputs keeps the base copies.
    const agent = path.join(build, "apps/rabi-agent");
    fs.renameSync(agent, path.join(root, "agent-backup"));
    const selfCandidate = createDeveloperCandidate(selfOptions);
    fs.renameSync(path.join(root, "agent-backup"), agent);
    for (const tree of ["apps/rabi-agent", "src/plugins"]) {
      assert.equal(fs.readFileSync(path.join(selfCandidate.packageRoot, tree, "obsolete.bin"), "utf8"), "skip\n");
    }
    assert.equal(selfCandidate instanceof Promise, false, 'the official public producer remains synchronous');
    assert.deepEqual(fs.readFileSync(path.join(selfCandidate.packageRoot, selfRoot, 'web/client.mjs')), clientBytes);
    assert.equal(fs.readFileSync(path.join(selfCandidate.packageRoot, 'scripts/new-rabiroute-developer-candidate.mjs'), 'utf8'), fs.readFileSync(new URL('./new-rabiroute-developer-candidate.mjs', import.meta.url), 'utf8'));
    const beforeInvalid = fs.readdirSync(versions).sort();
    for (const bad of [ { ...declaration, entry: '../escape.mjs' }, { ...declaration, files: [{ ...declaration.files[0], sha256: '0'.repeat(64) }] }, { ...declaration, files: [{ ...declaration.files[0], size: clientBytes.length + 1 }] } ]) {
      write(build, selfRoot + '/web/module.json', JSON.stringify(bad));
      assert.throws(() => createDeveloperCandidate(selfOptions), /Web package resources are invalid: example.self/);
      assert.deepEqual(fs.readdirSync(versions).sort(), beforeInvalid, 'invalid selected-package bytes cannot publish a partial candidate');
    }
    fs.rmSync(path.join(build, selfRoot), { recursive: true });
    const setupHelper = path.join(build, 'scripts/Migrate-LegacyWearableHealthTask.ps1');
    const helperBytes = fs.readFileSync(setupHelper);
    fs.unlinkSync(setupHelper);
    try {
      assert.throws(() => createDeveloperCandidate({ ...frozen, trackedManifest: undefined }), /Migrate-LegacyWearableHealthTask\.ps1/);
    } finally {
      fs.writeFileSync(setupHelper, helperBytes);
    }
    const receiptFile = path.join(build, "packages/rabi-knowledge-contract/receipt.mjs");
    const receiptSource = fs.readFileSync(receiptFile);
    fs.unlinkSync(receiptFile);
    assert.throws(() => createDeveloperCandidate({ baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.missing-knowledge" }), /packages\/rabi-knowledge-contract\/receipt\.mjs/);
    fs.writeFileSync(receiptFile, receiptSource);
    assert.equal(fs.readdirSync(versions).some(name => name.startsWith(".developer-staging-")), false);
    assert.equal(fs.readFileSync(path.join(result.packageRoot,"src/plugins/rabi-speech/rabispeech/all_day_capture.py"),"utf8"),"new capture\n");
    assert.equal(fs.existsSync(path.join(result.packageRoot,"plugin-adapters/rabi-speech/config.json")),false);
    assert.equal(fs.existsSync(path.join(result.packageRoot, "apps/rabi-agent/lib/client.mjs")), true);
    assert.equal(fs.readFileSync(path.join(base, "dist", "manager.js"), "utf8"), "old manager\n");
    const candidateOptions = { baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.incomplete-plugins" };
    const profileFile = path.join(build, "dist/plugins/profiles/desktop.json");
    const profileBytes = fs.readFileSync(profileFile);
    fs.unlinkSync(profileFile);
    assert.throws(() => createDeveloperCandidate(candidateOptions), /dist\/plugins\/profiles\/desktop\.json/);
    fs.writeFileSync(profileFile, profileBytes);
    const packagesRoot = path.join(build, "dist/plugins/packages");
    const packagesBackup = path.join(root, "packages-backup");
    fs.renameSync(packagesRoot, packagesBackup);
    assert.throws(() => createDeveloperCandidate(candidateOptions), /dist\/plugins\/packages\/example.runtime\/1\/rabi\.plugin\.json/);
    fs.renameSync(packagesBackup, packagesRoot);
    const managerFile = path.join(packagesRoot, "example.runtime/1/manager.mjs");
    fs.unlinkSync(managerFile);
    assert.throws(() => createDeveloperCandidate(candidateOptions), /example.runtime\/1\/manager\.mjs/);
    fs.writeFileSync(managerFile, "export {};\n");
    assert.equal(fs.readdirSync(versions).some(name => name.startsWith(".developer-staging-")), false);
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "package.json"), "utf8"), '{"scripts":{"build":"current"}}');
    assert.equal(fs.readFileSync(path.join(base, "package.json"), "utf8"), '{"scripts":{"build":"old"}}');
    assert.equal(JSON.parse(fs.readFileSync(path.join(result.packageRoot, "package-lock.json"), "utf8")).version, "0.3.1");
    write(build, "dist/plugins/packages/example/1/rabi.plugin.json", JSON.stringify({ id: "example", version: "1", entries: { web: { module: "web/client.mjs" } } }));
    assert.throws(() => createDeveloperCandidate({ baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.missing-web" }), /Web Bundle entry is missing: example/);
    assert.equal(fs.readdirSync(versions).some(name => name.startsWith(".developer-staging-")), false);
    write(build, "dist/plugins/packages/example/1/web/client.mjs", 'export { activate } from "/assets/missing.js";\n');
    assert.throws(() => createDeveloperCandidate({ baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.missing-asset" }), /ribiwebgui\/dist\/assets\/missing.js/);
    write(build, "package-lock.json", '{"lockfileVersion":3,"changed":true}');
    assert.throws(() => createDeveloperCandidate({ baseRoot: base, buildRoot: build, traySourceRoot: tray, hostCoreRoot: host, versionsRoot: versions, packageVersion: "0.2.2-dev.lock-change" }), /Dependency changes/);
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "dist", "manager.js"), "utf8"), "new manager\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "ribiwebgui", "dist", "index.html"), "utf8"), "new web\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "assets", "default-persona-plan-workflow.json"), "utf8"), "new workflow\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "docs", "rabi-agent-interfaces.md"), "utf8"), "new contract\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "plugins", "builtin", "test", "manager.mjs"), "utf8"), "new plugin\n");
    assert.equal(fs.existsSync(path.join(result.packageRoot, "plugins", "builtin", "retired")), false);
    assert.equal(fs.existsSync(path.join(result.packageRoot, "skills/retired")), false);
    assert.equal(fs.existsSync(path.join(result.packageRoot, "source-patches/retired.json")), false);
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "skills/source-hot-patch-development/SKILL.md"), "utf8"), "new source patch contract\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "source-patches/modules.json"), "utf8"), '{"modules":[]}\n');
    for (const name of releaseGuides) {
      assert.equal(fs.readFileSync(path.join(result.packageRoot, name), "utf8"), "current " + name + "\n");
      assert.equal(fs.readFileSync(path.join(base, name), "utf8"), "old release guide\n");
    }
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "skills/rabi-knowledge-search/SKILL.md"), "utf8"), "new knowledge search contract\n");
    assert.equal(fs.readFileSync(path.join(base, "docs", "rabi-agent-interfaces.md"), "utf8"), "old contract\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "desktop-runtime", "main.py"), "utf8"), "new tray\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "RabiRouteHost.Core.dll"), "utf8"), "new core\n");
    assert.equal(fs.readFileSync(path.join(result.packageRoot, "node_modules", "dep", "index.js"), "utf8"), "dependency\n");
    const manifest = JSON.parse(fs.readFileSync(path.join(result.packageRoot, "release-manifest.json"), "utf8"));
    assert.equal(manifest.releaseId, result.releaseId);
    assert.equal(manifest.payloadSha256, result.payloadSha256);
    assert.ok(manifest.files.some(entry => entry.path === "dist/manager.js"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed candidate construction removes only its private staging directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-developer-candidate-failure-"));
  const base = path.join(root, "base");
  const build = path.join(root, "build");
  const tray = path.join(root, "tray");
  const host = path.join(root, "host");
  const versions = path.join(root, "versions");
  try {
    write(base, "dist/manager.js", "old manager\n");
    write(base, "ribiwebgui/dist/index.html", "old web\n");
    write(base, "desktop-runtime/main.py", "old tray\n");
    write(base, "RabiRouteHost.Core.dll", "old core\n");
    write(base, "assets/default-persona-plan-workflow.json", "old workflow\n");
    write(base, "node.exe", "node\n");
    write(build, "dist/manager.js", "new manager\n");
    write(build, "assets/default-persona-plan-workflow.json", "new workflow\n");
    write(tray, "main.py", "new tray\n");
    write(host, "RabiRouteHost.Core.dll", "new core\n");
    fs.mkdirSync(versions, { recursive: true });
    write(versions, "stable/keep.txt", "keep\n");

    assert.throws(() => createDeveloperCandidate({
      baseRoot: base,
      buildRoot: build,
      traySourceRoot: tray,
      hostCoreRoot: host,
      versionsRoot: versions,
      packageVersion: "0.2.2-dev.failure"
    }), /ribiwebgui/i);
    assert.equal(fs.readFileSync(path.join(versions, "stable", "keep.txt"), "utf8"), "keep\n");
    assert.deepEqual(fs.readdirSync(versions), ["stable"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("developer activation contract uses one fenced Host replacement and never packages or starts children directly", () => {
  const source = fs.readFileSync(new URL("./Invoke-RabiRouteDeveloperApply.ps1", import.meta.url), "utf8");
  assert.match(source, /--command["']?,\s*["']status/);
  assert.match(source, /--command["']?,\s*["']quit/);
  assert.match(source, /--application-generation-id/);
  assert.match(source, /RabiRouteHost\.exe/);
  assert.match(source, /\$hostProcesses/);
  assert.match(source, /meta\.managerRuntime\.pid/);
  assert.doesNotMatch(source, /\$host\s*=/i);
  assert.doesNotMatch(source, /\[int\]\$meta\.pid/);
  assert.doesNotMatch(source, /Expand-Archive|Compress-Archive|ISCC|setup\.exe/i);
  assert.doesNotMatch(source, /dist\\manager\.js[^\r\n]*Start-Process|desktop-runtime[^\r\n]*Start-Process/i);
  assert.doesNotMatch(source, /879[0-9]/);
  assert.doesNotMatch(source, /NapCat|PersonaSync|Xiaomi/i);
});

test("developer activation serializes install mutation, CASes the pointer, and fences rollback identity", () => {
  const apply = fs.readFileSync(new URL("./Invoke-RabiRouteDeveloperApply.ps1", import.meta.url), "utf8");
  const install = fs.readFileSync(new URL("./Install-RabiRouteReleaseTransaction.ps1", import.meta.url), "utf8");

  for (const source of [apply, install]) {
    assert.match(source, /Local\\RabiRoute\.Install\./);
    assert.match(source, /SHA256/);
    assert.match(source, /WaitOne\(0\)/);
    assert.match(source, /AbandonedMutexException/);
    assert.match(source, /ReleaseMutex\(\)/);
  }

  const acquireIndex = apply.indexOf("$installMutex = Enter-InstallMutex $InstallRoot");
  const snapshotIndex = apply.indexOf("[IO.File]::ReadAllBytes($currentPath)");
  const stopIndex = apply.indexOf("Stop-HostGeneration $hostExe $previousStatus");
  const casIndex = apply.indexOf("Assert-CurrentPointerToken $currentPath $previousPointerToken");
  const switchIndex = apply.indexOf("Set-CurrentPointer $currentPath $nextPointerBytes");
  for (const index of [acquireIndex, snapshotIndex, stopIndex, casIndex, switchIndex]) assert.notEqual(index, -1);
  assert.ok(acquireIndex < snapshotIndex);
  assert.ok(stopIndex < casIndex && casIndex < switchIndex);

  assert.match(apply, /Assert-CurrentPointerToken \$currentPath \$candidatePointerToken/);
  assert.match(apply, /Assert-CurrentPointerReleaseId \$currentPath \$previousReleaseId/);
  assert.match(apply, /Wait-Ready \$hostExe \$currentPath \$manifest\.releaseId \$ReadyTimeoutSeconds/);
  assert.match(apply, /Wait-Ready \$hostExe \$currentPath \$previousReleaseId \$ReadyTimeoutSeconds/);
  assert.match(apply, /\$candidateStopFailure/);
  assert.doesNotMatch(apply, /catch\s*\{\s*\}/);
});

test("developer activation defaults cover the complete Host startup budget", () => {
  const host = fs.readFileSync(new URL('../desktop/windows-host/HostRuntime.cs', import.meta.url), 'utf8');
  const minutes = (name, key) => {
    // This checks the shipped defaults, not a user's configured timeout override.
    const declaration = host.split(/\r?\n/).find(line => line.includes(`${name} =>`));
    assert.ok(declaration?.includes(`HostTimeouts.Get("${key}",`), `Missing Host readiness owner: ${name}`);
    const match = declaration.match(/TimeSpan\.FromMinutes\((\d+)\)/);
    assert.ok(match, `Missing Host readiness default: ${name}`);
    return Number(match[1]) * 60;
  };
  // Both readiness phases, two 30-second health admissions, and 60 seconds for bootstrap.
  const minimum = minutes('ManagerReadyTimeout', 'host.manager.ready') + minutes('TrayReadyTimeout', 'host.tray.ready') + 2 * 30 + 60;
  const budgets = ['Invoke-RabiRouteDeveloperApply.ps1', 'Publish-RabiRouteDeveloperCandidate.ps1'].map(name => {
    const source = fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
    const match = source.match(/\[int\]\$ReadyTimeoutSeconds\s*=\s*(\d+)/);
    assert.ok(match, `Missing Developer readiness budget: ${name}`);
    const budget = Number(match[1]);
    assert.ok(budget >= minimum, `${name}: ${budget}s cannot cover Host startup (${minimum}s)`);
    return budget;
  });
  assert.equal(budgets[0], budgets[1]);
});

test("developer publishing rebuilds the Desktop runtime and Host Core by default", () => {
  const publish = fs.readFileSync(new URL("./Publish-RabiRouteDeveloperCandidate.ps1", import.meta.url), "utf8");
  assert.match(publish, /\[switch\]\$RebuildDesktopRuntime\s*=\s*\$true/);
  assert.match(publish, /\[switch\]\$RebuildHostCore\s*=\s*\$true/);
  assert.match(publish, /build-desktop-runtime\.ps1/);
  assert.match(publish, /build-windows-host\.ps1/);
});

test("developer lock compatibility permits only app version metadata, not dependency graph changes", () => {
  const base = { version: "0.3.0", lockfileVersion: 3, packages: { "": { version: "0.3.0", dependencies: { dep: "1.0.0" } }, "node_modules/dep": { version: "1.0.0", integrity: "original" } } };
  const next = structuredClone(base); next.version = "0.3.1"; next.packages[""].version = "0.3.1";
  assert.doesNotThrow(() => assertDeveloperLocksCompatible(JSON.stringify(base), JSON.stringify(next)));
  for (const change of [lock => { lock.packages["node_modules/dep"].version = "2.0.0"; }, lock => { lock.packages["node_modules/dep"].integrity = "changed"; }, lock => { lock.packages[""].dependencies.dep = "2.0.0"; }]) {
    const changed = structuredClone(next); change(changed);
    assert.throws(() => assertDeveloperLocksCompatible(JSON.stringify(base), JSON.stringify(changed)), /Dependency changes/);
  }
  assert.throws(() => assertDeveloperLocksCompatible("null", "null"), /valid v3/);
  assert.throws(() => assertDeveloperLocksCompatible("{", "{}"));
});
