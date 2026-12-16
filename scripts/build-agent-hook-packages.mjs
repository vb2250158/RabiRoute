import fs from 'node:fs/promises';
import path from 'node:path';
import { copyPluginPublicSource } from '../plugins/contracts/plugin-sdk/public-source.mjs';

import { buildWindowsHookRunner } from './lib/build-windows-hook-runner.mjs';
import { buildCodexMcpBundle } from "./lib/codex-mcp-package.mjs";
import { hookPackages, checkHookReleases, materializeHookText, checkIndependentHook } from "./lib/agent-hook-releases.mjs";
const root = process.cwd();
const output = path.join(root, 'dist', 'agent-hooks');
await fs.mkdir(path.join(output, '.agents', 'plugins'), { recursive: true });
const codexMarketplace = JSON.parse(await fs.readFile(path.join(root, '.agents/plugins/marketplace.json'), 'utf8'));
for (const plugin of codexMarketplace.plugins) if (plugin.source?.path) plugin.source.path = plugin.source.path.replace('./src/plugins/', './plugins/');
await fs.writeFile(path.join(output, '.agents/plugins/marketplace.json'), JSON.stringify(codexMarketplace, null, 2) + '\n');
// CodeBuddy reads marketplaces from `.codebuddy-plugin/marketplace.json`, so the
// WorkBuddy hook package ships its own manifest instead of relying on a network
// marketplace; `codebuddy plugin install` then works fully offline.
await fs.mkdir(path.join(output, '.codebuddy-plugin'), { recursive: true });
const codebuddyMarketplace = JSON.parse(await fs.readFile(path.join(root, '.codebuddy-plugin/marketplace.json'), 'utf8'));
for (const plugin of codebuddyMarketplace.plugins) if (typeof plugin.source === 'string') plugin.source = plugin.source.replace('./src/plugins/', './plugins/');
await fs.writeFile(path.join(output, '.codebuddy-plugin/marketplace.json'), JSON.stringify(codebuddyMarketplace, null, 2) + '\n');
for (const name of hookPackages) {
  const source = path.join(root, "src/plugins", name);
  await copyPluginPublicSource(source, path.join(output, "plugins", name), { replace: true });
}
const runner = path.join(output, 'plugins/rabi-workbuddy-context/scripts/rabi-hook.exe');
const native = buildWindowsHookRunner(runner);
if (native) {
  // Materialize native commands only when their binary and worker ship together.
  // WorkBuddy needs absolute paths, so its installer resolves the launcher later.
  for (const name of ["workbuddy", "codex", "antigravity"]) {
    const dir = path.join(output, "plugins", "rabi-" + name + "-context");
    if (name !== "workbuddy") await fs.copyFile(runner, path.join(dir, "scripts/rabi-hook.exe"));
    await fs.copyFile(path.join(root, "scripts/lib/windows-hook-worker.mjs"), path.join(dir, "scripts/windows-hook-worker.mjs"));
    if (name === "workbuddy") continue;
    const file = path.join(dir, name === "codex" ? "hooks/hooks.json" : "hooks.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    for (const group of Object.values(manifest.hooks).flat()) {
      for (const hook of group.hooks) {
        if (hook.type !== "command") continue;
        if (name === "codex" && hook.command.includes("rabi-codex-hook.mjs")) {
          // Codex Desktop uses PowerShell -Command from the session cwd. Invoke
          // the quoted path directly so the native runner retains the hook stdin.
          hook.commandWindows = '& "$env:PLUGIN_ROOT\\scripts\\rabi-hook.exe" "$env:PLUGIN_ROOT\\scripts\\rabi-codex-hook.mjs"';
        } else if (hook.command === "node scripts/rabi-antigravity-hook.mjs") {
          hook.command = "scripts\\rabi-hook.exe scripts\\rabi-antigravity-hook.mjs";
        }
      }
    }
    await fs.writeFile(file, JSON.stringify(manifest, null, 2) + "\n");
  }
} else if (process.platform === "win32") {
  console.warn("No native Hook launcher toolchain. Using portable Node commands.");
}
await materializeHookText(output, native);
await checkHookReleases(output, native);
// Use the same standalone, reviewed transport as the command adapters. Do
// not register synthetic host callbacks on agents without native events.
const bridge = path.join(output, "bridge");
await fs.mkdir(bridge, { recursive: true });
const entry = await fs.readFile(path.join(root, "scripts/lib/agent-hook-bridge.mjs"), "utf8");
await fs.writeFile(path.join(bridge, "agent-hook-bridge.mjs"), entry.replaceAll("\r\n", "\n"));
for (const file of ["agent-hook-runtime.mjs", "windows-host-discovery.mjs", "timeout-settings.mjs"]) {
  await fs.copyFile(path.join(output, "plugins/rabi-codex-context/scripts/lib", file), path.join(bridge, file));
}
const desktop = await buildCodexMcpBundle({ commandBundle: output, output: path.join(output, "codex-mcp") });
await checkIndependentHook(desktop, "codex-mcp");
await checkIndependentHook(bridge, "bridge");
console.log('Built Codex Desktop, command adapters, DSH and the shared Agent Hook bridge.');

if (!process.argv.includes("--hooks-only")) await import("./build-instance-agent-runtime.mjs");
