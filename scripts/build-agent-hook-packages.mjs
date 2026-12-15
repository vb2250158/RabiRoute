import fs from 'node:fs/promises';
import path from 'node:path';
import { copyPluginPublicSource } from '../plugins/contracts/plugin-sdk/public-source.mjs';

import { buildWindowsHookRunner } from './lib/build-windows-hook-runner.mjs';
import { syncHookRuntime } from "./sync-agent-hook-runtime.mjs";
await syncHookRuntime(true);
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
for (const name of ['rabi-codex-context', 'rabi-dsh-context', 'rabi-workbuddy-context', 'rabi-antigravity-context']) {
  const source = path.join(root, 'src/plugins', name);
  await copyPluginPublicSource(source, path.join(output, 'plugins', name), { replace: true });
  if (name !== 'rabi-dsh-context') await fs.copyFile(path.join(root, 'scripts/lib/timeout-settings.mjs'), path.join(output, 'plugins', name, 'scripts/lib/timeout-settings.mjs'));
  if (name !== 'rabi-dsh-context') await fs.copyFile(path.join(root, 'scripts/lib/windows-host-discovery.mjs'), path.join(output, 'plugins', name, 'scripts/lib/windows-host-discovery.mjs'));
}
const runner = path.join(output, 'plugins/rabi-workbuddy-context/scripts/rabi-hook.exe');
if (buildWindowsHookRunner(runner)) {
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
          hook.commandWindows = '"%PLUGIN_ROOT%\\scripts\\rabi-hook.exe" "%PLUGIN_ROOT%\\scripts\\rabi-codex-hook.mjs"';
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
console.log('Built Codex, DSH, WorkBuddy and Antigravity Hook installation packages.');

if (!process.argv.includes("--hooks-only")) await import("./build-instance-agent-runtime.mjs");
