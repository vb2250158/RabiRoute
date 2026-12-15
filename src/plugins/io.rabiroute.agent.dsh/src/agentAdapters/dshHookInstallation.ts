import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { runHookInstallation, type HookInstaller } from "@rabiroute/host-api/agentAdapters/hookInstallationShared";
const execute = promisify(execFile);

export function updateHooks(rootDir: string, run?: HookInstaller): Promise<{ message: string }> {
  return runHookInstallation(rootDir, "dsh", async () => {
    const packageRoot = path.join(rootDir, "dist", "agent-hooks", "plugins", "rabi-dsh-context");
    const profile = path.join(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), "profiles", "web");
    const installed = path.join(profile, "node_modules", "rabi-dsh-context");
    const patch = path.join(profile, "cordis.patch.yml");
    if (fs.existsSync(patch) && /^\s*-\s+id:\s*["']?rabi-dsh-context["']?\s*$/m.test(fs.readFileSync(patch, "utf8")) &&
        fs.existsSync(path.join(installed, "package.json")) && fs.existsSync(path.join(packageRoot, "package.json"))) {
      const current = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
      const incoming = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
      if (current.name === "rabi-dsh-context" && incoming.name === current.name && typeof current.version === "string" && current.version === incoming.version &&
          ["index.mjs", "manager-client.mjs", "agent-hook-runtime.mjs", "timeout-settings.mjs", "dsh-turn-tracker.mjs", "cordis.patch.yml"]
            .every(file => Boolean(fs.statSync(path.join(installed, file), { throwIfNoEntry: false })?.size))) {
        return { message: "DSH Hook 已安装，保留原插件实例。请从 DSH 插件列表核对启用状态。" };
      }
    }
    let cli = "";
    if (!run) {
      const profileRequire = createRequire(path.join(profile, "package.json"));
      try { cli = path.join(path.dirname(profileRequire.resolve("@deepseek-ai/dsh/package.json")), "lib", "bin.js"); }
      catch { throw new Error("未找到本机 DSH web profile 的 CLI，请先安装并配置 DSH。"); }
      if (!fs.existsSync(cli) || !fs.existsSync(path.join(packageRoot, "package.json"))) throw new Error("当前安装缺少 DSH Hook 安装包，请更新 RabiRoute 安装包后重试。");
    }
    const invoke = run ?? ((args: string[]) => execute(process.execPath, [cli, ...args], {
      cwd: rootDir, windowsHide: true, timeout: getTimeoutMs("backend.agentAdapters.hookInstallation.updateAgentHooks.execute.timeout", 60_000), maxBuffer: 1024 * 1024
    }));
    await invoke(["plugin", "--profile", "web", "add", packageRoot]);
    return { message: "Hook 已更新到本机 DSH web profile，重新加载该插件或重启 DSH 后生效。" };
  });
}
